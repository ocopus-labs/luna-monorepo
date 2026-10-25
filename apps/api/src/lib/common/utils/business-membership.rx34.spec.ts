/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
import { findRouteCapability, isOwnerRole } from '@ocopus/domain';
import {
  resolveBusinessMembership,
  resolveBusinessRoles,
  franchiseRoleForBusiness,
} from './business-membership.util';

/**
 * RX-34 guard matrix (franchise-plan F2 acceptance, §4 "Membership
 * mapping"): what an HQ member gets at company and franchisee outlets, and
 * that the mapped role never reaches the owner-only routes (delete business,
 * payment credentials, billing) at a franchisee outlet.
 */

type Outlet = {
  id: string;
  franchiseId: string | null;
  franchiseRelation: string | null;
  hqAccess: string | null;
};

const F = 'f-1';
const OUTLETS: Record<string, Outlet> = {
  company: {
    id: 'b-company',
    franchiseId: F,
    franchiseRelation: 'company',
    hqAccess: 'manager',
  },
  franchiseeManager: {
    id: 'b-fr-manager',
    franchiseId: F,
    franchiseRelation: 'franchisee',
    hqAccess: 'manager',
  },
  franchiseeConsole: {
    id: 'b-fr-console',
    franchiseId: F,
    franchiseRelation: 'franchisee',
    hqAccess: 'console',
  },
  // In no franchise: HQ membership gives nothing.
  solo: {
    id: 'b-solo',
    franchiseId: null,
    franchiseRelation: null,
    hqAccess: null,
  },
};

const MEMBERS: Record<string, { id: string; role: string }> = {
  owner: { id: 'fu-owner', role: 'franchise_owner' },
  area: { id: 'fu-area', role: 'area_manager' },
  viewer: { id: 'fu-viewer', role: 'viewer' },
};
/** The area manager's scope: the company and the opted-in franchisee outlet, not the console one. */
const AREA = new Set(['b-company', 'b-fr-manager', 'b-fr-console']);
const AREA_ONLY_COMPANY = new Set(['b-company']);

function makePrisma(opts: {
  franchiseStatus?: string;
  area?: Set<string>;
  direct?: { role: string } | null;
  /** Users whose direct row at the outlet is suspended/inactive. */
  suspended?: Set<string>;
}) {
  const area = opts.area ?? AREA;
  const byBusiness = new Map(Object.values(OUTLETS).map((o) => [o.id, o]));
  return {
    user: {
      findUnique: jest.fn(async () => ({ banned: false, banExpires: null })),
      findMany: jest.fn(async ({ where }: any) =>
        where.id.in.map((id: string) => ({
          id,
          banned: false,
          banExpires: null,
        })),
      ),
    },
    businessUser: {
      findFirst: jest.fn(async () =>
        opts.direct ? { id: 'bu-1', ...opts.direct, permissions: [] } : null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        opts.suspended && where.status?.not === 'active'
          ? where.userId.in
              .filter((u: string) => opts.suspended.has(u))
              .map((u: string) => ({ userId: u }))
          : [],
      ),
      count: jest.fn(async ({ where }: any) =>
        opts.suspended?.has(where.userId) && where.status?.not === 'active'
          ? 1
          : 0,
      ),
    },
    business: {
      findUnique: jest.fn(
        async ({ where }: any) => byBusiness.get(where.id) ?? null,
      ),
    },
    franchise: {
      findUnique: jest.fn(async () => ({
        status: opts.franchiseStatus ?? 'active',
      })),
    },
    franchiseUser: {
      findFirst: jest.fn(async ({ where }: any) => {
        const m = MEMBERS[where.userId];
        return m && where.franchiseId === F
          ? { id: m.id, role: m.role, permissions: ['x:y'] }
          : null;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        where.franchiseId === F
          ? where.userId.in
              .filter((u: string) => MEMBERS[u])
              .map((u: string) => ({
                id: MEMBERS[u].id,
                userId: u,
                role: MEMBERS[u].role,
              }))
          : [],
      ),
    },
    franchiseUserOutlet: {
      count: jest.fn(async ({ where }: any) =>
        where.franchiseUserId === 'fu-area' && area.has(where.businessId)
          ? 1
          : 0,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        where.franchiseUserId.in.includes('fu-area') &&
        area.has(where.businessId)
          ? [{ franchiseUserId: 'fu-area' }]
          : [],
      ),
    },
  } as any;
}

describe('RX-34 membership mapping (guard matrix)', () => {
  it.each([
    // user, outlet, expected business role (null = no access)
    ['owner', 'company', 'franchise_owner'],
    ['owner', 'franchiseeManager', 'manager'],
    ['owner', 'franchiseeConsole', null],
    ['owner', 'solo', null],
    ['area', 'company', 'manager'],
    ['area', 'franchiseeManager', 'manager'],
    ['area', 'franchiseeConsole', null],
    ['viewer', 'company', null],
    ['viewer', 'franchiseeManager', null],
    ['stranger', 'company', null],
  ])('%s at %s → %s', async (user, outlet, want) => {
    const prisma = makePrisma({});
    const m = await resolveBusinessMembership(prisma, user, OUTLETS[outlet].id);
    expect(m?.role ?? null).toBe(want);
    // The batch resolver (offline grants' staff list) agrees with the guard.
    const roles = await resolveBusinessRoles(prisma, OUTLETS[outlet].id, [
      user,
    ]);
    expect(roles.get(user) ?? null).toBe(want);
    expect(
      await franchiseRoleForBusiness(prisma, user, OUTLETS[outlet].id),
    ).toBe(want);
  });

  it('an area manager reaches only the outlets in its scope', async () => {
    const prisma = makePrisma({ area: AREA_ONLY_COMPANY });
    expect(
      (await resolveBusinessMembership(prisma, 'area', 'b-company'))?.role,
    ).toBe('manager');
    expect(
      await resolveBusinessMembership(prisma, 'area', 'b-fr-manager'),
    ).toBeNull();
  });

  it('a suspended franchise grants nothing anywhere', async () => {
    const prisma = makePrisma({ franchiseStatus: 'suspended' });
    for (const o of Object.values(OUTLETS)) {
      expect(await resolveBusinessMembership(prisma, 'owner', o.id)).toBeNull();
    }
  });

  it('a franchise owner keeps its permission list only as FRANCHISE_OWNER (company outlets)', async () => {
    const prisma = makePrisma({});
    expect(
      (await resolveBusinessMembership(prisma, 'owner', 'b-company'))
        ?.permissions,
    ).toEqual(['x:y']);
    expect(
      (await resolveBusinessMembership(prisma, 'owner', 'b-fr-manager'))
        ?.permissions,
    ).toEqual([]);
  });

  it("the outlet's own owner keeps its higher direct role at a franchisee outlet", async () => {
    const prisma = makePrisma({ direct: { role: 'restaurant_owner' } });
    const m = await resolveBusinessMembership(prisma, 'owner', 'b-fr-manager');
    expect(m).toMatchObject({ role: 'restaurant_owner', id: 'bu-1' });
    expect(m?.franchiseAccess).toBeUndefined();
  });

  it('a suspended direct row cuts off an area manager and an owner-as-MANAGER, never an owner at a company outlet (H2)', async () => {
    const prisma = makePrisma({ suspended: new Set(['area', 'owner']) });
    expect(
      await resolveBusinessMembership(prisma, 'area', 'b-company'),
    ).toBeNull();
    expect(
      await resolveBusinessMembership(prisma, 'owner', 'b-fr-manager'),
    ).toBeNull();
    expect(
      (await resolveBusinessMembership(prisma, 'owner', 'b-company'))?.role,
    ).toBe('franchise_owner');
    const roles = await resolveBusinessRoles(prisma, 'b-company', [
      'area',
      'owner',
    ]);
    expect([...roles.entries()]).toEqual([['owner', 'franchise_owner']]);
    const fr = await resolveBusinessRoles(prisma, 'b-fr-manager', ['owner']);
    expect(fr.size).toBe(0);
  });

  describe('HQ at a franchisee outlet is refused at owner-only routes', () => {
    const routes = [
      ['DELETE', '/api/v1/business/:businessId'],
      ['PUT', '/api/v1/business/:businessId/payment-credentials/:provider'],
    ] as const;

    it.each(routes)('%s %s needs an owner role', async (method, path) => {
      const route = findRouteCapability(method, path);
      expect(route).toBeDefined();
      const prisma = makePrisma({});
      const atFranchisee = await resolveBusinessMembership(
        prisma,
        'owner',
        'b-fr-manager',
      );
      const atCompany = await resolveBusinessMembership(
        prisma,
        'owner',
        'b-company',
      );
      expect(route.roles).not.toContain(atFranchisee.role);
      expect(route.roles).toContain(atCompany.role);
    });

    it('billing (an owner decision) is out of reach as MANAGER', async () => {
      const prisma = makePrisma({});
      const m = await resolveBusinessMembership(
        prisma,
        'owner',
        'b-fr-manager',
      );
      expect(isOwnerRole(m.role)).toBe(false);
    });
  });
});
