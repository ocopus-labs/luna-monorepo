/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- hand-built Prisma mocks and jest mock args are untyped */
/**
 * The real SubscriptionService pulls in the Dodo SDK; only its
 * `checkBusinessFeatureAccess` is used here, and the spec supplies it.
 */
jest.mock('src/modules/subscription/subscription.service', () => ({
  SubscriptionService: class {},
}));
jest.mock('src/modules/mail', () => ({ MailService: class {} }));

import { createHash } from 'crypto';
import {
  ApiKeyRejectedException,
  ApiKeyService,
  type ApiKeyActor,
} from './api-key.service';
import { USER_ROLES, getRolePermissions } from 'src/lib/auth/roles.constants';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';
import { DAY_MS } from './api-key.rules';

/**
 * API-key minting caps (AI-01/AI-03), live re-checks at validation (AI-02),
 * plan gating (AI-04), owner control over every key in the business, and the
 * phase C hardening: audit (BE-KEY-01), reasons (02), coded refusals (03),
 * usable-only cap (04), atomic rotate (05), display prefix (06), expiry (14),
 * activity (12) and the owner email (13).
 */

const OWNER: ApiKeyActor = {
  userId: 'u-owner',
  role: USER_ROLES.RESTAURANT_OWNER,
  permissions: getRolePermissions(USER_ROLES.RESTAURANT_OWNER),
  ip: '203.0.113.9',
};
const MANAGER: ApiKeyActor = {
  userId: 'u-mgr',
  role: USER_ROLES.MANAGER,
  permissions: getRolePermissions(USER_ROLES.MANAGER),
};

const RAW = 'pos_k_' + 'a'.repeat(32);
const HASH = createHash('sha256').update(RAW).digest('hex');
const inDays = (n: number) => new Date(Date.now() + n * DAY_MS);

const makeService = (opts: {
  plan?: boolean;
  keyRow?: Record<string, unknown> | null;
  rows?: Record<string, unknown>[];
  membership?: { id?: string; role: string; permissions: string[] } | null;
  business?: {
    enabledFeatures: string[];
    status: string;
    featureGraceExpiresAt?: Date | null;
    businessKind?: string;
  };
  usable?: number;
  updated?: number;
  mail?: boolean;
}) => {
  const store = new Map<string, unknown>();
  const cacheManager = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
    del: jest.fn((k: string) => {
      store.delete(k);
      return Promise.resolve();
    }),
  };
  const db = {
    membership: opts.membership === undefined ? null : opts.membership,
    business: opts.business ?? {
      enabledFeatures: ['pos', 'orders', 'customers', 'loyalty'],
      status: 'active',
    },
  };
  const prisma = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
    apiKey: {
      count: jest.fn().mockResolvedValue(opts.usable ?? 0),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'k-new', createdAt: new Date(), ...data }),
      ),
      findUnique: jest.fn().mockResolvedValue(opts.keyRow ?? null),
      findFirst: jest.fn().mockResolvedValue(opts.keyRow ?? null),
      findMany: jest.fn().mockResolvedValue(opts.rows ?? []),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: opts.updated ?? 1 }),
    },
    auditLog: {
      create: jest.fn().mockResolvedValue({ id: 'a-1' }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ banned: false, name: 'Asha' }),
    },
    franchise: { findUnique: jest.fn().mockResolvedValue(null) },
    businessUser: {
      findFirst: jest.fn(({ where }: { where: { status: unknown } }) =>
        Promise.resolve(where.status === 'active' ? db.membership : null),
      ),
      findMany: jest
        .fn()
        .mockResolvedValue([{ user: { email: 'owner@x.test' } }]),
    },
    // resolveEntitlement: no subscription row → Free.
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    business: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          franchiseId: null,
          featureGraceExpiresAt: null,
          name: 'Spice Route',
          slug: 'spice-route',
          type: 'restaurant',
          ...db.business,
        }),
      ),
    },
    franchiseUser: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    Promise.resolve(fn(prisma)),
  );
  const subscriptionService = {
    checkBusinessFeatureAccess: jest.fn().mockResolvedValue(opts.plan ?? true),
  };
  const sessions = { closeForKey: jest.fn().mockResolvedValue(1) };
  const mail = {
    sendSecurityNotice: jest.fn().mockResolvedValue({ success: true }),
  };
  const service = new ApiKeyService(
    prisma as never,
    subscriptionService as never,
    cacheManager as never,
    sessions as never,
    opts.mail === false ? undefined : (mail as never),
  );
  return { service, prisma, subscriptionService, store, db, sessions, mail };
};

const dto = (
  over: Partial<{
    scopes: string[];
    permissions: string[];
    expiresAt: string;
  }> = {},
) => ({
  name: 'k',
  scopes: ['orders'],
  permissions: ['operations:read'],
  expiresAt: inDays(90).toISOString(),
  ...over,
});

const flush = () => new Promise((r) => setImmediate(r));

function keyRow(over: Record<string, unknown> = {}) {
  return {
    id: 'k-1',
    name: 'k',
    keyPrefix: 'pos_k_abcdefgh',
    keyHash: HASH,
    userId: 'u-mgr',
    businessId: 'b-1',
    scopes: ['orders', 'loyalty'],
    permissions: ['operations:read', 'operations:update'],
    rateLimit: 60,
    isActive: true,
    inactiveReason: null,
    revokedAt: null,
    expiresAt: null,
    createdAt: new Date(Date.now() - 10 * DAY_MS),
    updatedAt: new Date(Date.now() - 10 * DAY_MS),
    lastUsedAt: null,
    lastUsedIp: null,
    user: { id: 'u-mgr', name: 'Mgr', email: 'm@x.test' },
    revokedBy: null,
    ...over,
  };
}

describe('ApiKeyService.generate — who may mint (AI-01, BE-KEY-11)', () => {
  it.each([USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT, 'viewer'])(
    '%s cannot mint a key, with the same ROLE_REQUIRED the guard sends',
    async (role) => {
      const { service, prisma } = makeService({});

      await expect(
        service.generate({ userId: 'u', role }, 'b-1', dto()),
      ).rejects.toMatchObject({
        response: {
          code: 'ROLE_REQUIRED',
          details: { requiredRoles: expect.arrayContaining(['manager']) },
        },
      });
      expect(prisma.apiKey.create).not.toHaveBeenCalled();
    },
  );

  it('staff cannot list, see activity or the catalogue either', async () => {
    const { service } = makeService({});
    const staff = { userId: 'u', role: USER_ROLES.STAFF };
    await expect(service.list(staff, 'b-1')).rejects.toMatchObject({
      response: { code: 'ROLE_REQUIRED' },
    });
    await expect(service.activity(staff, 'b-1')).rejects.toMatchObject({
      response: { code: 'ROLE_REQUIRED' },
    });
    await expect(service.catalogue(staff, 'b-1')).rejects.toMatchObject({
      response: { code: 'ROLE_REQUIRED' },
    });
  });

  it('a manager can mint within their permissions', async () => {
    const { service } = makeService({});
    const { key } = await service.generate(MANAGER, 'b-1', dto());
    expect(key).toMatch(/^pos_k_/);
  });

  it('only owners may grant the destructive scope, refused with a code', async () => {
    const { service } = makeService({});
    await expect(
      service.generate(
        MANAGER,
        'b-1',
        dto({ scopes: ['orders', 'destructive'] }),
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'API_KEY_SCOPE_NOT_GRANTABLE',
        details: { refused: ['destructive'], scopes: ['destructive'] },
      },
    });
    await expect(
      service.generate(
        OWNER,
        'b-1',
        dto({ scopes: ['orders', 'destructive'] }),
      ),
    ).resolves.toBeDefined();
  });
});

describe('ApiKeyService.generate — permission ceiling (AI-03, BE-KEY-03)', () => {
  it('caps at the caller’s effective permissions, listing what was refused', async () => {
    const { service } = makeService({});
    const revoked: ApiKeyActor = {
      ...MANAGER,
      permissions: getRolePermissions(USER_ROLES.MANAGER).filter(
        (p) => p !== 'billing:process_payment',
      ),
    };

    await expect(
      service.generate(
        revoked,
        'b-1',
        dto({ permissions: ['operations:read', 'billing:process_payment'] }),
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'API_KEY_SCOPE_NOT_GRANTABLE',
        details: {
          refused: ['billing:process_payment'],
          permissions: ['billing:process_payment'],
        },
      },
    });
  });

  it('refuses permissions above the role even if the member row lists them', async () => {
    const { service } = makeService({});
    const escalated: ApiKeyActor = {
      ...MANAGER,
      permissions: [
        ...getRolePermissions(USER_ROLES.MANAGER),
        'billing:refund',
      ],
    };

    await expect(
      service.generate(
        escalated,
        'b-1',
        dto({ permissions: ['billing:refund'] }),
      ),
    ).rejects.toMatchObject({
      response: { code: 'API_KEY_SCOPE_NOT_GRANTABLE' },
    });
  });

  it('grantable returns the same effective cap and grantable scopes', () => {
    const { service } = makeService({});
    const revoked: ApiKeyActor = {
      ...MANAGER,
      permissions: ['operations:read', 'billing:refund'],
    };

    const grantable = service.getGrantablePermissions(revoked);
    expect(grantable.permissions).toEqual(['operations:read']);
    expect(grantable.scopes).not.toContain('destructive');
    expect(service.getGrantablePermissions(OWNER).scopes).toContain(
      'destructive',
    );
  });
});

describe('ApiKeyService.generate — the cap (BE-KEY-03/04, D16)', () => {
  it('refuses a sixth usable key with API_KEY_LIMIT_REACHED and the limit', async () => {
    const { service, prisma } = makeService({ usable: 5 });

    await expect(service.generate(OWNER, 'b-1', dto())).rejects.toMatchObject({
      status: 409,
      response: { code: 'API_KEY_LIMIT_REACHED', details: { limit: 5 } },
    });
    expect(prisma.apiKey.create).not.toHaveBeenCalled();
  });

  it('counts only usable keys: revoked and expired keys hold no slot', async () => {
    const { service, prisma } = makeService({ usable: 4 });

    await service.generate(OWNER, 'b-1', dto());

    const { where } = prisma.apiKey.count.mock.calls[0][0];
    expect(where).toMatchObject({ businessId: 'b-1', isActive: true });
    expect(where.OR).toEqual([
      { expiresAt: null },
      { expiresAt: { gt: expect.any(Date) } },
    ]);
  });

  it('counts and creates under a per-business lock in one transaction', async () => {
    const { service, prisma } = makeService({});

    await service.generate(OWNER, 'b-1', dto());

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRaw).toHaveBeenCalled();
    const lockKey = prisma.$executeRaw.mock.calls[0].slice(1);
    expect(lockKey).toEqual(['api_keys:b-1']);
    const order = [
      prisma.$executeRaw.mock.invocationCallOrder[0],
      prisma.apiKey.count.mock.invocationCallOrder[0],
      prisma.apiKey.create.mock.invocationCallOrder[0],
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe('ApiKeyService.generate — expiry (BE-KEY-14, D13)', () => {
  it.each([
    ['in the past', inDays(-1), 'past'],
    ['more than a year away', inDays(400), 'too_far'],
  ])('refuses an expiry %s', async (_label, at, reason) => {
    const { service, prisma } = makeService({});
    await expect(
      service.generate(OWNER, 'b-1', dto({ expiresAt: at.toISOString() })),
    ).rejects.toMatchObject({
      response: {
        code: 'API_KEY_EXPIRY_INVALID',
        details: { reason, maxDays: 365 },
      },
    });
    expect(prisma.apiKey.create).not.toHaveBeenCalled();
  });

  it('accepts one year exactly and stores it', async () => {
    const { service, prisma } = makeService({});
    const at = inDays(365);
    await service.generate(OWNER, 'b-1', dto({ expiresAt: at.toISOString() }));
    expect(prisma.apiKey.create.mock.calls[0][0].data.expiresAt).toEqual(at);
  });
});

describe('ApiKeyService.generate — key shape (BE-KEY-06)', () => {
  it('stores a display prefix that is not part of the secret, and only the hash', async () => {
    const { service, prisma } = makeService({});
    const { key, apiKey } = await service.generate(OWNER, 'b-1', dto());

    expect(key).toMatch(/^pos_k_[a-z2-9]{8}_[0-9a-f]{32}$/);
    const data = prisma.apiKey.create.mock.calls[0][0].data;
    expect(data.keyPrefix).toBe(key.slice(0, 14));
    expect(data.keyHash).toBe(createHash('sha256').update(key).digest('hex'));
    // The secret part is whole and separate from the shown prefix.
    expect(key.split('_')[3]).toHaveLength(32);
    expect(JSON.stringify(apiKey)).not.toContain(key.split('_')[3]);
    expect(JSON.stringify(data)).not.toContain(key);
  });
});

describe('ApiKeyService — audit (BE-KEY-01)', () => {
  it('creating a key writes an audit row in the same transaction, without the secret', async () => {
    const { service, prisma } = makeService({});
    const { key } = await service.generate(OWNER, 'b-1', dto());

    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const row = prisma.auditLog.create.mock.calls[0][0].data;
    expect(row).toMatchObject({
      businessId: 'b-1',
      userId: 'u-owner',
      action: 'api_key.created',
      resource: 'api_key',
      resourceId: 'k-new',
      ipAddress: '203.0.113.9',
      details: {
        keyId: 'k-new',
        scopes: ['orders'],
        permissions: ['operations:read'],
      },
    });
    expect(JSON.stringify(row)).not.toContain(key);
  });

  it('a failed audit write fails the create (it is inside the transaction)', async () => {
    const { service, prisma } = makeService({});
    prisma.auditLog.create.mockRejectedValueOnce(new Error('db down'));
    await expect(service.generate(OWNER, 'b-1', dto())).rejects.toThrow(
      'db down',
    );
  });

  it('revoking writes a revoked row with who and when', async () => {
    const { service, prisma } = makeService({ keyRow: keyRow() });

    await service.revoke('k-1', OWNER, 'b-1');

    expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
      where: { id: 'k-1', businessId: 'b-1', isActive: true },
      data: expect.objectContaining({
        isActive: false,
        revokedById: 'u-owner',
        inactiveReason: 'revoked',
        revokedAt: expect.any(Date),
      }),
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'api_key.revoked',
      resourceId: 'k-1',
    });
  });

  it('revoking an already revoked key is a no-op: no second row, no session work', async () => {
    const { service, prisma, sessions } = makeService({
      keyRow: keyRow({ isActive: false }),
      updated: 0,
    });

    await service.revoke('k-1', OWNER, 'b-1');

    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(sessions.closeForKey).not.toHaveBeenCalled();
  });
});

describe('ApiKeyService — plan gating (AI-04)', () => {
  it('refuses to mint without the api plan feature', async () => {
    const { service, subscriptionService } = makeService({ plan: false });

    await expect(service.generate(OWNER, 'b-1', dto())).rejects.toMatchObject({
      response: { code: 'PLAN_FEATURE_REQUIRED' },
    });
    expect(subscriptionService.checkBusinessFeatureAccess).toHaveBeenCalledWith(
      'b-1',
      'api',
    );
  });

  it('refuses to validate a key once the plan lacks api', async () => {
    const { service } = makeService({
      plan: false,
      keyRow: keyRow(),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });

    await expect(service.validate(RAW)).rejects.toMatchObject({
      reason: 'plan',
    });
  });
});

describe('ApiKeyService.validate — the minter’s current standing (AI-02)', () => {
  it('rejects a key whose minter was removed', async () => {
    const { service } = makeService({ keyRow: keyRow(), membership: null });

    await expect(service.validate(RAW)).rejects.toMatchObject({
      reason: 'minter_removed',
    });
  });

  it('rejects a key whose minter was downgraded to staff', async () => {
    const { service } = makeService({
      keyRow: keyRow(),
      membership: { id: 'bu-1', role: 'staff', permissions: [] },
    });

    await expect(service.validate(RAW)).rejects.toBeInstanceOf(
      ApiKeyRejectedException,
    );
  });

  it.each(['suspended', 'deleted'])(
    'rejects every key of a %s business',
    async (status) => {
      const { service } = makeService({
        keyRow: keyRow(),
        membership: { id: 'bu-1', role: 'manager', permissions: [] },
        business: { enabledFeatures: ['pos'], status },
      });

      await expect(service.validate(RAW)).rejects.toMatchObject({
        reason: 'business_status',
      });
    },
  );

  it('narrows the key to the minter’s current effective permissions', async () => {
    const { service } = makeService({
      keyRow: keyRow(),
      membership: {
        id: 'bu-1',
        role: 'manager',
        // operations:update revoked after mint
        permissions: getRolePermissions(USER_ROLES.MANAGER).filter(
          (p) => p !== 'operations:update',
        ),
      },
    });

    const validated = await service.validate(RAW);
    expect(validated.permissions).toEqual(['operations:read']);
  });

  it('drops scopes for disabled features and destructive for non-owners', async () => {
    const { service } = makeService({
      keyRow: keyRow({ scopes: ['orders', 'loyalty', 'destructive'] }),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
      business: { enabledFeatures: ['pos', 'orders'], status: 'active' },
    });

    const validated = await service.validate(RAW);
    expect(validated.scopes).toEqual(['orders']);
  });

  it('a warehouse key loses the selling scopes it was minted with (RX-08)', async () => {
    const { service } = makeService({
      keyRow: keyRow({ scopes: ['orders', 'payments', 'inventory', 'menu'] }),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
      business: {
        enabledFeatures: ['analytics', 'menu', 'inventory', 'pos'],
        status: 'active',
        businessKind: 'warehouse',
      },
    });

    const validated = await service.validate(RAW);
    expect(validated.scopes).toEqual(['inventory', 'menu']);
  });

  it('a removal takes effect on the next request once the membership cache is invalidated', async () => {
    const { service, store, db } = makeService({
      keyRow: keyRow(),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    await expect(service.validate(RAW)).resolves.toBeDefined();
    expect(store.has(accessCacheKeys.membership('u-mgr', 'b-1'))).toBe(true);

    db.membership = null;
    store.delete(accessCacheKeys.membership('u-mgr', 'b-1'));

    await expect(service.validate(RAW)).rejects.toBeInstanceOf(
      ApiKeyRejectedException,
    );
  });

  it.each([
    ['revoked', { isActive: false, inactiveReason: 'revoked' }],
    ['rotated', { isActive: false, inactiveReason: 'rotated' }],
    ['expired', { expiresAt: new Date(Date.now() - 1000) }],
  ])('refuses a %s key', async (reason, over) => {
    const { service } = makeService({
      keyRow: keyRow(over),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    await expect(service.validate(RAW)).rejects.toMatchObject({ reason });
  });

  it('a key with no expiry (minted before it was required) keeps working', async () => {
    const { service } = makeService({
      keyRow: keyRow({ expiresAt: null }),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    await expect(service.validate(RAW)).resolves.toMatchObject({ id: 'k-1' });
  });

  it('refuses malformed and unknown keys without saying which', async () => {
    const { service, prisma } = makeService({ keyRow: null });

    const malformed = await service.validate('nope').catch((e: unknown) => e);
    const unknown = await service.validate(RAW).catch((e: unknown) => e);

    expect(malformed).toMatchObject({ reason: 'malformed' });
    expect(unknown).toMatchObject({ reason: 'unknown' });
    expect((malformed as Error).message).toBe((unknown as Error).message);
    // A malformed key never reaches the lookup.
    expect(prisma.apiKey.findUnique).toHaveBeenCalledTimes(1);
  });

  it('stamps the last caller network, never the full address', async () => {
    const { service, prisma } = makeService({
      keyRow: keyRow(),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });

    await service.validate(RAW, '198.51.100.77');

    expect(prisma.apiKey.update).toHaveBeenCalledWith({
      where: { id: 'k-1' },
      data: { lastUsedAt: expect.any(Date), lastUsedIp: '198.51.100.0/24' },
    });
  });
});

describe('ApiKeyService.list — reasons, window and limit (BE-KEY-02/03, D15)', () => {
  const managerMember = {
    id: 'bu-1',
    role: 'manager',
    permissions: [] as string[],
  };

  it('an owner lists every key in the business', async () => {
    const { service, prisma } = makeService({});
    await service.list(OWNER, 'b-1');
    expect(prisma.apiKey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { businessId: 'b-1' } }),
    );
  });

  it('a manager lists only their own', async () => {
    const { service, prisma } = makeService({});
    await service.list(MANAGER, 'b-1');
    expect(prisma.apiKey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'b-1', userId: 'u-mgr' },
      }),
    );
  });

  it('returns the server limit and the business-wide usable count', async () => {
    const { service } = makeService({ usable: 3 });
    const result = await service.list(OWNER, 'b-1');
    expect(result).toMatchObject({ limit: 5, activeCount: 3, keys: [] });
  });

  it('labels each inactive key with why', async () => {
    const { service } = makeService({
      membership: managerMember,
      rows: [
        keyRow({ id: 'live', permissions: ['operations:read'] }),
        keyRow({
          id: 'rev',
          isActive: false,
          inactiveReason: 'revoked',
          revokedAt: new Date(),
          revokedBy: { id: 'u-owner', name: 'Asha' },
        }),
        keyRow({
          id: 'rot',
          isActive: false,
          inactiveReason: 'rotated',
          revokedAt: new Date(),
        }),
        keyRow({ id: 'exp', expiresAt: inDays(-2) }),
      ],
    });

    const { keys } = await service.list(OWNER, 'b-1');
    const byId = Object.fromEntries(keys.map((k) => [k.id, k]));

    expect(byId.live).toMatchObject({
      isActive: true,
      inactiveReason: null,
      access: 'read',
    });
    expect(byId.rev).toMatchObject({
      isActive: false,
      inactiveReason: 'revoked',
      revokedBy: { name: 'Asha' },
    });
    expect(byId.rot.inactiveReason).toBe('rotated');
    expect(byId.exp.inactiveReason).toBe('expired');
  });

  it('a key whose minter left shows minter_removed', async () => {
    const { service } = makeService({ membership: null, rows: [keyRow()] });
    const { keys } = await service.list(OWNER, 'b-1');
    expect(keys[0].inactiveReason).toBe('minter_removed');
  });

  it('without the plan every working key shows plan; while suspended, business_status', async () => {
    const noPlan = makeService({
      plan: false,
      membership: managerMember,
      rows: [keyRow()],
    });
    expect((await noPlan.service.list(OWNER, 'b-1')).keys[0]).toMatchObject({
      inactiveReason: 'plan',
    });

    const suspended = makeService({
      membership: managerMember,
      rows: [keyRow()],
      business: { enabledFeatures: [], status: 'suspended' },
    });
    expect(
      (await suspended.service.list(OWNER, 'b-1')).keys[0].inactiveReason,
    ).toBe('business_status');
  });

  it('drops revoked and expired keys 90 days after they stopped', async () => {
    const { service } = makeService({
      membership: managerMember,
      rows: [
        keyRow({
          id: 'old-rev',
          isActive: false,
          inactiveReason: 'revoked',
          revokedAt: new Date(Date.now() - 91 * DAY_MS),
        }),
        keyRow({
          id: 'new-rev',
          isActive: false,
          inactiveReason: 'revoked',
          revokedAt: new Date(Date.now() - 89 * DAY_MS),
        }),
        keyRow({ id: 'old-exp', expiresAt: inDays(-91) }),
      ],
    });
    const { keys } = await service.list(OWNER, 'b-1');
    expect(keys.map((k) => k.id)).toEqual(['new-rev']);
  });

  it('flags write and destructive access', async () => {
    const { service } = makeService({
      membership: managerMember,
      rows: [keyRow({ scopes: ['orders', 'destructive'] })],
    });
    const [row] = (await service.list(OWNER, 'b-1')).keys;
    expect(row).toMatchObject({ access: 'write', destructive: true });
  });
});

describe('ApiKeyService — owners control every key (AI-02)', () => {
  it('an owner revokes another member’s key, scoped to the business', async () => {
    const { service, prisma } = makeService({ keyRow: keyRow() });

    await service.revoke('k-1', OWNER, 'b-1');

    expect(prisma.apiKey.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'k-1', businessId: 'b-1' } }),
    );
  });

  it('a manager can only revoke their own key', async () => {
    const { service, prisma } = makeService({ keyRow: null });

    await expect(service.revoke('k-1', MANAGER, 'b-1')).rejects.toMatchObject({
      response: { code: 'API_KEY_NOT_FOUND' },
    });
    expect(prisma.apiKey.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'k-1', businessId: 'b-1', userId: 'u-mgr' },
      }),
    );
  });
});

describe('ApiKeyService.rotate — atomic, same lifetime (BE-KEY-05)', () => {
  it('rotation that would now be refused leaves the old key active', async () => {
    const { service, prisma } = makeService({
      keyRow: keyRow({ userId: 'u-mgr', permissions: ['billing:refund'] }),
    });

    await expect(service.rotate('k-1', MANAGER, 'b-1')).rejects.toMatchObject({
      response: { code: 'API_KEY_SCOPE_NOT_GRANTABLE' },
    });
    expect(prisma.apiKey.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('revokes the old key and creates the new one in one transaction, with an audit row', async () => {
    const { service, prisma } = makeService({
      keyRow: keyRow({ permissions: ['operations:read'], scopes: ['orders'] }),
    });

    const { key } = await service.rotate('k-1', MANAGER, 'b-1');

    expect(key).toMatch(/^pos_k_/);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'k-1',
        businessId: 'b-1',
        userId: 'u-mgr',
        isActive: true,
      },
      data: expect.objectContaining({
        isActive: false,
        inactiveReason: 'rotated',
        revokedById: 'u-mgr',
      }),
    });
    expect(prisma.apiKey.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'api_key.rotated',
      details: { rotatedFromId: 'k-1' },
    });
  });

  it('a lost race (the key was revoked meanwhile) creates nothing', async () => {
    const { service, prisma } = makeService({
      keyRow: keyRow({ permissions: ['operations:read'], scopes: ['orders'] }),
      updated: 0,
    });

    await expect(service.rotate('k-1', MANAGER, 'b-1')).rejects.toMatchObject({
      response: { code: 'API_KEY_NOT_FOUND' },
    });
    expect(prisma.apiKey.create).not.toHaveBeenCalled();
  });

  it('keeps the old lifetime from now, never a past expiry', async () => {
    const createdAt = new Date(Date.now() - 100 * DAY_MS);
    const expiresAt = new Date(Date.now() - 10 * DAY_MS + 30 * DAY_MS);
    const { service, prisma } = makeService({
      keyRow: keyRow({
        permissions: ['operations:read'],
        scopes: ['orders'],
        createdAt,
        expiresAt, // 120-day lifetime, 20 days left
      }),
    });

    const before = Date.now();
    await service.rotate('k-1', MANAGER, 'b-1');

    const next = prisma.apiKey.create.mock.calls[0][0].data.expiresAt as Date;
    const lifetime = expiresAt.getTime() - createdAt.getTime();
    expect(next.getTime()).toBeGreaterThanOrEqual(before + lifetime);
    expect(next.getTime()).toBeLessThanOrEqual(Date.now() + lifetime);
  });

  it('a key with no expiry gets the 90-day default on rotation', async () => {
    const { service, prisma } = makeService({
      keyRow: keyRow({
        permissions: ['operations:read'],
        scopes: ['orders'],
        expiresAt: null,
      }),
    });

    await service.rotate('k-1', MANAGER, 'b-1');

    const next = prisma.apiKey.create.mock.calls[0][0].data.expiresAt as Date;
    expect(Math.round((next.getTime() - Date.now()) / DAY_MS)).toBe(90);
  });

  it('only the caller’s own usable keys can be rotated', async () => {
    const { service, prisma } = makeService({ keyRow: null });
    await expect(service.rotate('k-1', OWNER, 'b-1')).rejects.toMatchObject({
      response: { code: 'API_KEY_NOT_FOUND' },
    });
    expect(prisma.apiKey.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'k-1',
      userId: 'u-owner',
      businessId: 'b-1',
      isActive: true,
    });
  });
});

describe('ApiKeyService.setExpiry (BE-KEY-14)', () => {
  it('sets an expiry on a key that had none, audited', async () => {
    const { service, prisma } = makeService({ keyRow: keyRow() });
    const at = inDays(30);

    await expect(
      service.setExpiry('k-1', OWNER, 'b-1', { expiresAt: at.toISOString() }),
    ).resolves.toEqual(at);

    expect(prisma.apiKey.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'k-1', businessId: 'b-1', isActive: true },
      data: { expiresAt: at },
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'api_key.expiry_set',
      details: { previousExpiresAt: null },
    });
  });

  it('managers only for their own keys, and never past a year', async () => {
    const { service, prisma } = makeService({ keyRow: keyRow() });
    await service.setExpiry('k-1', MANAGER, 'b-1', {
      expiresAt: inDays(30).toISOString(),
    });
    expect(prisma.apiKey.findFirst.mock.calls[0][0].where).toMatchObject({
      userId: 'u-mgr',
    });

    await expect(
      service.setExpiry('k-1', OWNER, 'b-1', {
        expiresAt: inDays(500).toISOString(),
      }),
    ).rejects.toMatchObject({ response: { code: 'API_KEY_EXPIRY_INVALID' } });
  });
});

describe('ApiKeyService.setExpiry — forward only', () => {
  it('refuses to push an existing expiry later', async () => {
    const { service, prisma } = makeService({
      keyRow: keyRow({ expiresAt: inDays(10) }),
    });
    await expect(
      service.setExpiry('k-1', OWNER, 'b-1', {
        expiresAt: inDays(60).toISOString(),
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'API_KEY_EXPIRY_INVALID',
        details: { reason: 'later_than_current' },
      },
    });
    expect(prisma.apiKey.updateMany).not.toHaveBeenCalled();
  });

  it('brings an expiry forward', async () => {
    const { service } = makeService({
      keyRow: keyRow({ expiresAt: inDays(60) }),
    });
    const at = inDays(5);
    await expect(
      service.setExpiry('k-1', OWNER, 'b-1', { expiresAt: at.toISOString() }),
    ).resolves.toEqual(at);
  });
});

describe('ApiKeyService — audit rows never hold legacy secret bits', () => {
  it('a pre-BE-KEY-06 prefix is written as the bare marker', async () => {
    const { service, prisma } = makeService({
      keyRow: keyRow({ keyPrefix: 'pos_k_a1b2c3' }),
    });
    await service.revoke('k-1', OWNER, 'b-1');
    expect(prisma.auditLog.create.mock.calls[0][0].data.details.keyPrefix).toBe(
      'pos_k_',
    );
  });

  it('a new display prefix is kept', async () => {
    const { service, prisma } = makeService({});
    const { key } = await service.generate(OWNER, 'b-1', dto());
    expect(prisma.auditLog.create.mock.calls[0][0].data.details.keyPrefix).toBe(
      key.slice(0, 14),
    );
  });
});

describe('ApiKeyService.activity (BE-KEY-12)', () => {
  it('owners see the business’s last 20 key rows', async () => {
    const { service, prisma } = makeService({});
    prisma.auditLog.findMany.mockResolvedValueOnce([
      {
        id: 'a-1',
        action: 'api_key.created',
        resourceId: 'k-1',
        details: { name: 'Tally', keyPrefix: 'pos_k_abcdefgh' },
        createdAt: new Date(),
        user: { id: 'u-owner', name: 'Asha' },
      },
    ]);

    const { items } = await service.activity(OWNER, 'b-1');

    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'b-1', resource: 'api_key' },
        take: 20,
      }),
    );
    expect(items[0]).toMatchObject({
      action: 'api_key.created',
      keyName: 'Tally',
      keyPrefix: 'pos_k_abcdefgh',
      actor: { name: 'Asha' },
    });
  });

  it('managers see only rows for their own keys', async () => {
    const { service, prisma } = makeService({ rows: [{ id: 'k-9' }] });
    await service.activity(MANAGER, 'b-1');
    expect(prisma.auditLog.findMany.mock.calls[0][0].where).toEqual({
      businessId: 'b-1',
      resource: 'api_key',
      resourceId: { in: ['k-9'] },
    });
  });

  it('a manager with no keys gets nothing and no audit query', async () => {
    const { service, prisma } = makeService({ rows: [] });
    await expect(service.activity(MANAGER, 'b-1')).resolves.toEqual({
      items: [],
    });
    expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
  });
});

describe('ApiKeyService — owner email on write keys (BE-KEY-13)', () => {
  it('emails the owners when a key with write access is created, without the key', async () => {
    const { service, mail } = makeService({});
    const { key } = await service.generate(
      OWNER,
      'b-1',
      dto({ permissions: ['operations:read', 'operations:update'] }),
    );
    await flush();

    expect(mail.sendSecurityNotice).toHaveBeenCalledTimes(1);
    const [to, data] = mail.sendSecurityNotice.mock.calls[0];
    expect(to).toBe('owner@x.test');
    expect(JSON.stringify(data)).not.toContain(key);
    expect(JSON.stringify(data)).toContain(key.slice(0, 14));
  });

  it('a destructive key says so', async () => {
    const { service, mail } = makeService({});
    await service.generate(
      OWNER,
      'b-1',
      dto({ scopes: ['orders', 'destructive'] }),
    );
    await flush();
    expect(mail.sendSecurityNotice.mock.calls[0][1].heading).toContain(
      'destructive',
    );
  });

  it('a read-only key sends nothing', async () => {
    const { service, mail } = makeService({});
    await service.generate(OWNER, 'b-1', dto());
    await flush();
    expect(mail.sendSecurityNotice).not.toHaveBeenCalled();
  });

  it('emails on rotation of a write key too', async () => {
    const { service, mail } = makeService({
      keyRow: keyRow({
        scopes: ['orders'],
        permissions: ['operations:read', 'operations:update'],
      }),
    });
    await service.rotate('k-1', MANAGER, 'b-1');
    await flush();
    expect(mail.sendSecurityNotice.mock.calls[0][1].subject).toContain(
      'rotated',
    );
  });

  it('a mail failure never fails the key', async () => {
    const { service, mail } = makeService({});
    mail.sendSecurityNotice.mockRejectedValueOnce(new Error('resend down'));
    await expect(
      service.generate(
        OWNER,
        'b-1',
        dto({ permissions: ['operations:update'] }),
      ),
    ).resolves.toBeDefined();
    await flush();
  });
});

describe('ApiKeyService — revoke/rotate close live MCP sessions (L4)', () => {
  it('revoking a key closes its sessions', async () => {
    const { service, sessions } = makeService({ keyRow: keyRow() });

    await service.revoke('k-1', OWNER, 'b-1');

    expect(sessions.closeForKey).toHaveBeenCalledWith('k-1');
  });

  it('rotating a key closes the old key’s sessions', async () => {
    const { service, sessions } = makeService({
      keyRow: keyRow({ permissions: ['operations:read'], scopes: ['orders'] }),
    });

    await service.rotate('k-1', MANAGER, 'b-1');

    expect(sessions.closeForKey).toHaveBeenCalledWith('k-1');
  });

  it('a refused revoke closes nothing', async () => {
    const { service, sessions } = makeService({ keyRow: null });

    await service.revoke('k-1', MANAGER, 'b-1').catch(() => undefined);

    expect(sessions.closeForKey).not.toHaveBeenCalled();
  });
});

describe('ApiKeyService.validate — feature grace is read-only (L3)', () => {
  it('marks gated scopes read-only while the grace period runs', async () => {
    const { service } = makeService({
      keyRow: keyRow({ scopes: ['orders', 'loyalty'] }),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
      business: {
        enabledFeatures: ['orders', 'loyalty'],
        status: 'active',
        featureGraceExpiresAt: new Date(Date.now() + 86_400_000),
      },
    });

    const validated = await service.validate(RAW);
    expect(validated.scopes).toEqual(['orders', 'loyalty']);
    expect(validated.readOnlyScopes).toEqual(['loyalty']);
  });

  it('no read-only scopes once the grace period has passed', async () => {
    const { service } = makeService({
      keyRow: keyRow({ scopes: ['orders', 'loyalty'] }),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
      business: {
        enabledFeatures: ['orders', 'loyalty'],
        status: 'active',
        featureGraceExpiresAt: new Date(Date.now() - 1000),
      },
    });

    expect((await service.validate(RAW)).readOnlyScopes).toEqual([]);
  });
});

describe('ApiKeyService.catalogue (BE-KEY-10)', () => {
  it('labels in the business vocabulary with the server limits', async () => {
    const { service } = makeService({});
    const catalogue = await service.catalogue(MANAGER, 'b-1');
    expect(catalogue.limit).toBe(5);
    expect(catalogue.maxExpiryDays).toBe(365);
    expect(catalogue.scopes.find((s) => s.id === 'orders')?.label).toBe(
      'Orders',
    );
  });
});
