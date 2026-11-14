import {
  FEATURE_REGISTRY,
  can,
  planFeaturesForTier,
  setupCapabilities,
  uiCapabilities,
  uiCapabilityDefinitions,
} from '@ocopus/domain';
import { CapabilitiesService } from './capabilities.service';
import { CapabilitiesController } from './capabilities.controller';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';

const ALL = FEATURE_REGISTRY.filter((f) => !f.planOnly).map((f) => f.slug);
const NOW = new Date('2026-10-13T00:00:00Z');

function setup(type = 'restaurant') {
  const findUnique = jest.fn().mockResolvedValue({ type });
  const prisma = { business: { findUnique } };
  const service = new CapabilitiesService(prisma as never, {} as never);
  return { service, findUnique };
}

function member(
  role: string,
  state: Partial<{
    enabledFeatures: string[];
    tier: string;
    grants: string[];
    status: string;
    featureGraceExpiresAt: string | null;
    businessKind: string;
  }> = {},
): RequestBusinessUser {
  return {
    id: 'bu1',
    role,
    permissions: [],
    business: {
      enabledFeatures: ALL,
      featureGraceExpiresAt: null,
      status: 'active',
      tier: 'PRO',
      ...state,
    },
  };
}

describe('CapabilitiesService (BE-TAURI-01)', () => {
  it('reads the business type scoped to the authorised business id only', async () => {
    const { service, findUnique } = setup();
    await service.forMember('biz-1', member('staff'), NOW);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'biz-1' },
      select: { type: true },
    });
  });

  it('answers exactly what can() answers for the guards’ context', async () => {
    const { service } = setup();
    for (const role of ['restaurant_owner', 'manager', 'staff', 'accountant']) {
      const set = await service.forMember('biz-1', member(role), NOW);
      const caps = uiCapabilities(set);
      const ctx = {
        role,
        businessType: 'restaurant',
        businessStatus: 'active',
        enabledFeatures: ALL,
        planFeatures: planFeaturesForTier('PRO', ALL),
        graceActive: false,
      };
      for (const [id, def] of uiCapabilityDefinitions()) {
        expect([role, id, caps.allowed(id)]).toEqual([
          role,
          id,
          can(ctx, def).allowed,
        ]);
      }
    }
  });

  it('only owner roles get the home setup card (VE-17, CQ-13)', async () => {
    const { service } = setup();
    const answers: Record<string, boolean> = {};
    for (const role of ['restaurant_owner', 'manager', 'staff', 'accountant']) {
      const caps = uiCapabilities(
        await service.forMember('biz-1', member(role), NOW),
      );
      answers[role] = caps.allowed('home.setup');
    }
    expect(answers).toEqual({
      restaurant_owner: true,
      manager: false,
      staff: false,
      accountant: false,
    });
  });

  it('STAFF get no money surfaces (staff-money rule)', async () => {
    const { service } = setup();
    const caps = uiCapabilities(
      await service.forMember('biz-1', member('staff'), NOW),
    );
    expect(caps.allowed('pos.sell')).toBe(true);
    expect(caps.allowed('orders.list')).toBe(true);
    for (const id of [
      'home.money',
      'payments.summary',
      'expenses.summary',
      'customers.money',
      'drawer.history',
      'analytics.sales',
      'nav.payments',
      'nav.analytics',
    ] as const) {
      expect([id, caps.allowed(id)]).toEqual([id, false]);
    }
  });

  it('returns ids and reasons only, never routes, and omits role denials', async () => {
    const { service } = setup();
    const set = await service.forMember('biz-1', member('accountant'), NOW);
    const body = JSON.stringify(set);
    expect(body).not.toContain('/api/');
    expect(body).not.toContain('Controller');
    expect(Object.values(set.denied)).not.toContain('role');
    expect(set).toMatchObject({
      role: 'accountant',
      tier: 'PRO',
      grace: false,
    });
    expect(set.version).toMatch(/^[\w-]+:[\w-]+$/);
  });

  it('a suspended business answers with business surfaces blocked', async () => {
    const { service } = setup();
    const set = await service.forMember(
      'biz-1',
      member('restaurant_owner', { status: 'suspended' }),
      NOW,
    );
    expect(set.denied['pos.sell']).toBe('business_blocked');
    expect(set.allowed).not.toContain('pos.sell');
  });

  it('grace makes writes read-only and is reported', async () => {
    const { service } = setup();
    const set = await service.forMember(
      'biz-1',
      member('restaurant_owner', {
        tier: 'FREE',
        featureGraceExpiresAt: '2026-11-01T00:00:00Z',
      }),
      NOW,
    );
    expect(set.grace).toBe(true);
    expect(set.denied['inventory.create']).toBe('grace_readonly');
    expect(set.allowed).toContain('inventory.list');
  });

  it('names the plan for a feature the tier cannot grant (explainPlan)', async () => {
    const { service } = setup();
    const set = await service.forMember(
      'biz-1',
      member('restaurant_owner', {
        tier: 'FREE',
        enabledFeatures: ['pos', 'orders', 'menu'],
      }),
      NOW,
    );
    expect(set.denied['inventory.list']).toBe('plan');
  });

  it('a feature grant opens what the tier alone would not (pricing v3 §2.2)', async () => {
    const { service } = setup();
    const state = {
      tier: 'FREE',
      enabledFeatures: ['pos', 'orders', 'menu', 'inventory'],
    };
    const without = await service.forMember(
      'biz-1',
      member('restaurant_owner', state),
      NOW,
    );
    expect(without.allowed).not.toContain('inventory.list');
    const granted = await service.forMember(
      'biz-1',
      member('restaurant_owner', { ...state, grants: ['inventory'] }),
      NOW,
    );
    expect(granted.allowed).toContain('inventory.list');
    // The grants are part of the context hash.
    expect(granted.version).not.toBe(without.version);
  });

  it('the version changes with the context and is stable otherwise', async () => {
    const { service } = setup();
    const a = await service.forMember('biz-1', member('staff'), NOW);
    const b = await service.forMember('biz-1', member('staff'), NOW);
    const c = await service.forMember('biz-1', member('manager'), NOW);
    expect(a.version).toBe(b.version);
    expect(c.version).not.toBe(a.version);
    expect(c.version.split(':')[0]).toBe(a.version.split(':')[0]);
  });
});

describe('CapabilitiesController', () => {
  function response() {
    const headers: Record<string, string> = {};
    const res = {
      statusCode: 200,
      setHeader: (k: string, v: string) => (headers[k] = v),
      status: (code: number) => {
        res.statusCode = code;
        return res;
      },
    };
    return { res, headers };
  }

  it('sets the ETag and answers 304 when it matches', async () => {
    const { service } = setup();
    const controller = new CapabilitiesController(service);
    const first = response();
    const body = await controller.get(
      'biz-1',
      member('staff'),
      { headers: {} } as never,
      first.res as never,
    );
    expect(body?.allowed).toContain('pos.sell');
    expect(first.headers.ETag).toBe(`"${body?.version}"`);

    const again = response();
    const second = await controller.get(
      'biz-1',
      member('staff'),
      { headers: { 'if-none-match': first.headers.ETag } } as never,
      again.res as never,
    );
    expect(second).toBeUndefined();
    expect(again.res.statusCode).toBe(304);
  });
});

describe('setup capabilities (TAURI-02)', () => {
  it('answers exactly what setupCapabilities() answers for the guards’ context', async () => {
    const { service, findUnique } = setup('cafe');
    for (const role of ['restaurant_owner', 'manager', 'staff', 'accountant']) {
      const m = member(role, { enabledFeatures: ['pos', 'menu'] });
      const got = await service.setupForMember('biz-1', m);
      expect(got).toEqual(
        setupCapabilities({
          role,
          businessType: 'cafe',
          businessStatus: 'active',
          enabledFeatures: ['pos', 'menu'],
        }),
      );
    }
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'biz-1' },
      select: { type: true },
    });
  });

  it('an owner may save every step; staff may save none of the owner steps', async () => {
    const { service } = setup();
    const owner = await service.setupForMember(
      'biz-1',
      member('restaurant_owner'),
    );
    expect(owner.editEssentials).toBe(true);
    expect(owner.toggleFeatures).toBe(true);
    const staff = await service.setupForMember('biz-1', member('staff'));
    expect(staff.editEssentials).toBe(false);
    expect(staff.toggleFeatures).toBe(false);
  });

  it('a suspended business allows nothing', async () => {
    const { service } = setup();
    const got = await service.setupForMember(
      'biz-1',
      member('restaurant_owner', { status: 'suspended' }),
    );
    expect(Object.values(got).every((v) => v === false)).toBe(true);
  });

  it('forUser evaluates from the cached membership and access state, like the guard', async () => {
    const state = {
      enabledFeatures: ALL,
      featureGraceExpiresAt: null,
      status: 'active',
      tier: 'FREE',
      type: 'restaurant',
    };
    const get = jest.fn((key: string) =>
      Promise.resolve(
        key.includes('features') ? state : { role: 'staff', permissions: [] },
      ),
    );
    const findUnique = jest.fn();
    const service = new CapabilitiesService(
      { business: { findUnique } } as never,
      { get, set: jest.fn() } as never,
    );
    const viaUser = await service.forUser('u-1', 'b-1');
    const viaGuard = await service.forMember('b-1', {
      role: 'staff',
      permissions: [],
      business: state,
    });
    expect(viaUser).toEqual(viaGuard);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('forUser answers null without a membership', async () => {
    // Not cached, and the database has no such business for this user.
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: 'u-1', banned: false }),
      },
      businessUser: { findFirst: jest.fn().mockResolvedValue(null) },
      business: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const service = new CapabilitiesService(
      prisma as never,
      { get: jest.fn().mockResolvedValue(undefined), set: jest.fn() } as never,
    );
    await expect(service.forUser('u-1', 'b-1')).resolves.toBeNull();
  });

  it('404s when the business is gone', async () => {
    const findUnique = jest.fn().mockResolvedValue(null);
    const service = new CapabilitiesService(
      {
        business: { findUnique },
      } as never,
      {} as never,
    );
    await expect(
      service.setupForMember('x', member('staff')),
    ).rejects.toThrow();
  });
});

describe('CapabilitiesService: memo and the type from the access state (perf PR 2)', () => {
  const withType = (role: string, type: string, extra = {}) => {
    const m = member(role, extra);
    (m.business as Record<string, unknown>).type = type;
    return m;
  };

  it('takes the business type from the guard state: no read', async () => {
    const { service, findUnique } = setup('salon');
    const set = await service.forMember(
      'biz-1',
      withType('staff', 'restaurant'),
      NOW,
    );
    const read = await setup('restaurant').service.forMember(
      'biz-1',
      member('staff'),
      NOW,
    );
    expect(findUnique).not.toHaveBeenCalled();
    expect(set).toEqual(read);
  });

  it('the same context is evaluated once and gives an equal set', async () => {
    const { service } = setup();
    const a = await service.forMember(
      'biz-1',
      withType('manager', 'restaurant'),
      NOW,
    );
    const b = await service.forMember(
      'biz-2',
      withType('manager', 'restaurant'),
      NOW,
    );
    expect(b).toEqual(a);
    expect(b.allowed).toBe(a.allowed);
  });

  it('a different role, tier, status or type is a different evaluation', async () => {
    const { service } = setup();
    const staff = await service.forMember(
      'biz-1',
      withType('staff', 'restaurant'),
      NOW,
    );
    const owner = await service.forMember(
      'biz-1',
      withType('restaurant_owner', 'restaurant'),
      NOW,
    );
    const blocked = await service.forMember(
      'biz-1',
      withType('restaurant_owner', 'restaurant', { status: 'suspended' }),
      NOW,
    );
    expect(staff.version).not.toBe(owner.version);
    expect(staff.allowed).not.toEqual(owner.allowed);
    expect(blocked.version).not.toBe(owner.version);
    expect(blocked.allowed).not.toEqual(owner.allowed);
  });
});

describe('CapabilitiesService — warehouse kind (RX-08)', () => {
  it('a warehouse owner gets no till, orders, payments or tables; stock stays', async () => {
    const { service } = setup('retail');
    const set = await service.forMember(
      'biz-1',
      member('restaurant_owner', {
        businessKind: 'warehouse',
        tier: 'ENTERPRISE',
      }),
      NOW,
    );
    const caps = uiCapabilities(set);
    for (const id of [
      'nav.pos',
      'nav.orders',
      'nav.payments',
      'nav.cash-drawer',
      'nav.customers',
    ]) {
      expect(caps.allowed(id as never)).toBe(false);
    }
    expect(caps.allowed('nav.inventory' as never)).toBe(true);
    expect(caps.reason('nav.pos' as never)).toBe(
      'feature_unavailable_for_type',
    );
  });

  it('a store keeps the version it had before the kind existed', async () => {
    const { service } = setup('retail');
    const before = await service.forMember('biz-1', member('manager'), NOW);
    const store = await service.forMember(
      'biz-1',
      member('manager', { businessKind: 'store' }),
      NOW,
    );
    const warehouse = await service.forMember(
      'biz-1',
      member('manager', { businessKind: 'warehouse' }),
      NOW,
    );
    expect(store.version).toBe(before.version);
    expect(warehouse.version).not.toBe(store.version);
  });
});
