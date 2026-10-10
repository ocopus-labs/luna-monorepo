/**
 * The real SubscriptionService pulls in the Dodo SDK; only its
 * `checkBusinessFeatureAccess` is used here, and the spec supplies it.
 */
jest.mock('src/modules/subscription/subscription.service', () => ({
  SubscriptionService: class {},
}));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { createHash } from 'crypto';
import { ApiKeyService, type ApiKeyActor } from './api-key.service';
import { USER_ROLES, getRolePermissions } from 'src/lib/auth/roles.constants';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';

/**
 * API-key minting caps (AI-01/AI-03), live re-checks at validation (AI-02),
 * plan gating (AI-04) and owner control over every key in the business.
 */

const OWNER: ApiKeyActor = {
  userId: 'u-owner',
  role: USER_ROLES.RESTAURANT_OWNER,
  permissions: getRolePermissions(USER_ROLES.RESTAURANT_OWNER),
};
const MANAGER: ApiKeyActor = {
  userId: 'u-mgr',
  role: USER_ROLES.MANAGER,
  permissions: getRolePermissions(USER_ROLES.MANAGER),
};

const RAW = 'pos_k_' + 'a'.repeat(32);
const HASH = createHash('sha256').update(RAW).digest('hex');

const makeService = (opts: {
  plan?: boolean;
  keyRow?: Record<string, unknown> | null;
  membership?: { id?: string; role: string; permissions: string[] } | null;
  business?: {
    enabledFeatures: string[];
    status: string;
    featureGraceExpiresAt?: Date | null;
  };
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
    apiKey: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'k-new', ...data }),
      ),
      findUnique: jest.fn().mockResolvedValue(opts.keyRow ?? null),
      findFirst: jest.fn().mockResolvedValue(opts.keyRow ?? null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ banned: false }) },
    franchise: { findUnique: jest.fn().mockResolvedValue(null) },
    businessUser: {
      findFirst: jest.fn(({ where }: { where: { status: unknown } }) =>
        Promise.resolve(where.status === 'active' ? db.membership : null),
      ),
    },
    // resolveEntitlement: no subscription row → Free.
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    restaurant: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          franchiseId: null,
          featureGraceExpiresAt: null,
          ...db.business,
        }),
      ),
    },
    franchiseUser: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const subscriptionService = {
    checkBusinessFeatureAccess: jest.fn().mockResolvedValue(opts.plan ?? true),
  };
  const sessions = { closeForKey: jest.fn().mockResolvedValue(1) };
  const service = new ApiKeyService(
    prisma as never,
    subscriptionService as never,
    cacheManager as never,
    sessions as never,
  );
  return { service, prisma, subscriptionService, store, db, sessions };
};

const dto = (
  over: Partial<{ scopes: string[]; permissions: string[] }> = {},
) => ({
  name: 'k',
  scopes: ['orders'],
  permissions: ['operations:read'],
  ...over,
});

describe('ApiKeyService.generate — who may mint (AI-01)', () => {
  it.each([USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT, 'viewer'])(
    '%s cannot mint a key',
    async (role) => {
      const { service, prisma } = makeService({});

      await expect(
        service.generate({ userId: 'u', role }, 'b-1', dto()),
      ).rejects.toMatchObject({
        response: { code: 'API_KEY_ROLE_REQUIRED' },
      });
      expect(prisma.apiKey.create).not.toHaveBeenCalled();
    },
  );

  it('a manager can mint within their permissions', async () => {
    const { service } = makeService({});
    const { key } = await service.generate(MANAGER, 'b-1', dto());
    expect(key).toMatch(/^pos_k_/);
  });

  it('only owners may grant the destructive scope', async () => {
    const { service } = makeService({});

    await expect(
      service.generate(
        MANAGER,
        'b-1',
        dto({ scopes: ['orders', 'destructive'] }),
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.generate(
        OWNER,
        'b-1',
        dto({ scopes: ['orders', 'destructive'] }),
      ),
    ).resolves.toBeDefined();
  });
});

describe('ApiKeyService.generate — permission ceiling (AI-03)', () => {
  it('caps at the caller’s effective permissions, not the role defaults', async () => {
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
        dto({ permissions: ['billing:process_payment'] }),
      ),
    ).rejects.toThrow(BadRequestException);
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
    ).rejects.toThrow(BadRequestException);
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

    await expect(service.validate(RAW)).rejects.toThrow(ForbiddenException);
  });
});

function keyRow(over: Record<string, unknown> = {}) {
  return {
    id: 'k-1',
    name: 'k',
    keyHash: HASH,
    userId: 'u-mgr',
    restaurantId: 'b-1',
    scopes: ['orders', 'loyalty'],
    permissions: ['operations:read', 'operations:update'],
    rateLimit: 60,
    isActive: true,
    expiresAt: null,
    user: { id: 'u-mgr', name: 'Mgr', email: 'm@x.test' },
    ...over,
  };
}

describe('ApiKeyService.validate — the minter’s current standing (AI-02)', () => {
  it('rejects a key whose minter was removed', async () => {
    const { service } = makeService({ keyRow: keyRow(), membership: null });

    await expect(service.validate(RAW)).rejects.toThrow('no longer has access');
  });

  it('rejects a key whose minter was downgraded to staff', async () => {
    const { service } = makeService({
      keyRow: keyRow(),
      membership: { id: 'bu-1', role: 'staff', permissions: [] },
    });

    await expect(service.validate(RAW)).rejects.toThrow(ForbiddenException);
  });

  it.each(['suspended', 'deleted'])(
    'rejects every key of a %s business',
    async (status) => {
      const { service } = makeService({
        keyRow: keyRow(),
        membership: { id: 'bu-1', role: 'manager', permissions: [] },
        business: { enabledFeatures: ['pos'], status },
      });

      await expect(service.validate(RAW)).rejects.toThrow(ForbiddenException);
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

  it('a removal takes effect on the next request once the membership cache is invalidated', async () => {
    const { service, store, db } = makeService({
      keyRow: keyRow(),
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    await expect(service.validate(RAW)).resolves.toBeDefined();
    expect(store.has(accessCacheKeys.membership('u-mgr', 'b-1'))).toBe(true);

    db.membership = null;
    store.delete(accessCacheKeys.membership('u-mgr', 'b-1'));

    await expect(service.validate(RAW)).rejects.toThrow(ForbiddenException);
  });
});

describe('ApiKeyService — owners control every key (AI-02)', () => {
  it('an owner lists every key in the business', async () => {
    const { service, prisma } = makeService({});
    await service.list(OWNER, 'b-1');
    expect(prisma.apiKey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { restaurantId: 'b-1' } }),
    );
  });

  it('a manager lists only their own', async () => {
    const { service, prisma } = makeService({});
    await service.list(MANAGER, 'b-1');
    expect(prisma.apiKey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: 'b-1', userId: 'u-mgr' },
      }),
    );
  });

  it('an owner revokes another member’s key, scoped to the business', async () => {
    const { service, prisma } = makeService({ keyRow: keyRow() });

    await service.revoke('k-1', OWNER, 'b-1');

    expect(prisma.apiKey.findFirst).toHaveBeenCalledWith({
      where: { id: 'k-1', restaurantId: 'b-1' },
    });
    expect(prisma.apiKey.update).toHaveBeenCalledWith({
      where: { id: 'k-1' },
      data: { isActive: false },
    });
  });

  it('a manager can only revoke their own key', async () => {
    const { service, prisma } = makeService({ keyRow: null });

    await expect(service.revoke('k-1', MANAGER, 'b-1')).rejects.toThrow(
      'API key not found',
    );
    expect(prisma.apiKey.findFirst).toHaveBeenCalledWith({
      where: { id: 'k-1', restaurantId: 'b-1', userId: 'u-mgr' },
    });
  });

  it('rotation that would now be refused leaves the old key active', async () => {
    const { service, prisma } = makeService({
      keyRow: keyRow({ userId: 'u-mgr', permissions: ['billing:refund'] }),
    });

    await expect(service.rotate('k-1', MANAGER, 'b-1')).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.apiKey.update).not.toHaveBeenCalled();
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
