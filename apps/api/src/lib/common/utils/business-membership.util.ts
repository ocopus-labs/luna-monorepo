import type { PrismaService } from 'src/modules/prisma';
import { getRoleRank } from 'src/lib/auth/roles.constants';
import {
  franchiseRoleAtOutlet,
  mapFranchiseRoleToBusinessRole,
} from '@ocopus/domain';

/**
 * A resolved, active membership of a user in a business.
 *
 * Same shape `BusinessAccessGuard` writes to `request.businessUser`: `id` is the
 * BusinessUser row id when the user has one (also when franchise access
 * outranks it), and is absent for pure franchise-fallback access.
 */
export interface BusinessMembership {
  id?: string;
  role: string;
  permissions: string[];
  franchiseAccess?: boolean;
}

/** The slice of Prisma the lookup needs — lets callers pass a narrow mock. */
export type MembershipPrisma = Pick<
  PrismaService,
  | 'businessUser'
  | 'business'
  | 'franchiseUser'
  | 'franchise'
  | 'franchiseUserOutlet'
  | 'user'
>;

/** The franchise columns of a business the mapping reads (RX-34). */
export interface FranchiseOutletRow {
  id: string;
  franchiseId: string | null;
  franchiseRelation?: string | null;
  hqAccess?: string | null;
}

/** `select` for {@link FranchiseOutletRow}. */
export const FRANCHISE_OUTLET_SELECT = {
  id: true,
  franchiseId: true,
  franchiseRelation: true,
  hqAccess: true,
} as const;

// The franchise→business role mapping (PRD 00 R3) lives in @ocopus/domain.
export { mapFranchiseRoleToBusinessRole };

/**
 * A platform ban (`User.banned`) that is still in force. A ban with a past
 * `banExpires` is lifted, the same rule Better Auth's admin plugin applies at
 * sign-in. A user row that cannot be found is treated as banned (fail closed).
 */
export function isUserBanned(
  user: { banned?: boolean | null; banExpires?: Date | string | null } | null,
  now = new Date(),
): boolean {
  if (!user) return true;
  if (user.banned !== true) return false;
  if (!user.banExpires) return true;
  return new Date(user.banExpires) > now;
}

/**
 * The franchise membership a user holds over a business, mapped to a business
 * role — or null (RX-34 mapping, franchise-plan §4, `franchiseRoleAtOutlet`):
 *
 * - company outlet: franchise owner → FRANCHISE_OWNER; area manager with the
 *   outlet in its `franchise_user_outlets` → MANAGER;
 * - franchisee outlet with `hq_access = manager`: owner or scoped area
 *   manager → MANAGER (never an owner role: HQ can't delete a franchisee's
 *   business or touch its payment credentials, billing or owners);
 * - franchisee outlet with `hq_access = console`: nothing at the outlet.
 *
 * Null too when the business is in no franchise, the franchise is not
 * `active` (suspended or deleted franchises grant nothing — M1), or the user
 * has no active membership in it. Franchise viewers get nothing at outlets.
 */
export async function resolveFranchiseAccess(
  prisma: Pick<
    MembershipPrisma,
    'franchise' | 'franchiseUser' | 'franchiseUserOutlet'
  >,
  userId: string,
  business: FranchiseOutletRow | null | undefined,
): Promise<{ role: string; permissions: string[] } | null> {
  const franchiseId = business?.franchiseId;
  if (!business || !franchiseId) return null;

  const franchise = await prisma.franchise.findUnique({
    where: { id: franchiseId },
    select: { status: true },
  });
  if (franchise?.status !== 'active') return null;

  const franchiseUser = await prisma.franchiseUser.findFirst({
    where: { userId, franchiseId, status: 'active' },
    select: { id: true, role: true, permissions: true },
  });
  if (!franchiseUser) return null;

  const inAreaScope =
    franchiseUser.role === 'area_manager'
      ? (await prisma.franchiseUserOutlet.count({
          where: {
            franchiseId,
            franchiseUserId: franchiseUser.id,
            businessId: business.id,
          },
        })) > 0
      : false;

  const role = franchiseRoleAtOutlet(franchiseUser.role, {
    relation: business.franchiseRelation ?? null,
    hqAccess: business.hqAccess ?? null,
    inAreaScope,
  });
  if (!role) return null;
  // A franchise owner at a company outlet keeps its franchise-level
  // permission list; MANAGER access is the role's own (no custom list).
  return {
    role,
    permissions: role === 'franchise_owner' ? franchiseUser.permissions : [],
  };
}

/** The franchise-mapped role a user holds over a business, or null. */
export async function franchiseRoleForBusiness(
  prisma: Pick<
    MembershipPrisma,
    'business' | 'franchise' | 'franchiseUser' | 'franchiseUserOutlet'
  >,
  userId: string,
  businessId: string,
): Promise<string | null> {
  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: FRANCHISE_OUTLET_SELECT,
  });
  const access = await resolveFranchiseAccess(prisma, userId, business);
  return access?.role ?? null;
}

/**
 * Resolve whether `userId` may act inside `businessId`, without throwing.
 *
 * The single source of truth for membership resolution — `BusinessAccessGuard`,
 * the socket gateways, `BusinessService` and API-key validation all call this.
 *
 *  1. A banned user (`User.banned`, unexpired) gets nothing.
 *  2. A restaurant that does not exist grants nothing.
 *  3. Franchise access counts only through an `active` franchise, mapped by
 *     the outlet's relation and HQ access (RX-34, `resolveFranchiseAccess`):
 *     owners are FRANCHISE_OWNER at company outlets and MANAGER at franchisee
 *     outlets that opted in; area managers MANAGER at their scoped outlets;
 *     viewers nothing.
 *  4. An active direct row and franchise access: the higher-ranked role wins.
 *     Without this a location manager could add the franchise owner as
 *     `staff` and so demote them at that location (H2).
 *  5. A suspended/inactive direct row does not block franchise *owner*
 *     access at a company outlet — otherwise suspending that row locked the
 *     franchise owner out of their own location (H2). It does block every
 *     other franchise-mapped access (area managers, owners as MANAGER at a
 *     franchisee outlet; RX-34).
 *
 * Returns `null` when nothing grants access, so non-HTTP callers can decide
 * how to refuse.
 *
 * Plain function rather than a provider: `src/lib` holds no `@Injectable`s.
 */
export async function resolveBusinessMembership(
  prisma: MembershipPrisma,
  userId: string,
  businessId: string,
): Promise<BusinessMembership | null> {
  if (!userId || !businessId) return null;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { banned: true, banExpires: true },
  });
  if (isUserBanned(user)) return null;

  const businessUser = await prisma.businessUser.findFirst({
    where: { userId, businessId, status: 'active' },
    select: { id: true, role: true, permissions: true },
  });

  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: FRANCHISE_OUTLET_SELECT,
  });
  if (!business) return null;

  const franchise = await resolveFranchiseAccess(prisma, userId, business);

  if (businessUser) {
    if (
      franchise &&
      getRoleRank(franchise.role) > getRoleRank(businessUser.role)
    ) {
      return {
        id: businessUser.id,
        role: franchise.role,
        permissions: franchise.permissions,
        franchiseAccess: true,
      };
    }
    return {
      id: businessUser.id,
      role: businessUser.role,
      permissions: businessUser.permissions,
    };
  }

  if (!franchise) return null;

  // RX-34: only a franchise owner at a company outlet keeps access past a
  // suspended or inactive direct row (H2: suspending it must not lock the
  // owner out of their own outlet). Anyone else HQ maps in (an area
  // manager, an owner as MANAGER at a franchisee outlet) is cut off by it:
  // the outlet's suspension wins.
  if (
    franchise.role !== 'franchise_owner' &&
    (await prisma.businessUser.count({
      where: { userId, businessId, status: { not: 'active' } },
    })) > 0
  ) {
    return null;
  }

  return {
    role: franchise.role,
    permissions: franchise.permissions,
    franchiseAccess: true,
  };
}

/**
 * The effective business role of each of `userIds` in `businessId`, with the
 * same rules as {@link resolveBusinessMembership} (bans, active direct rows,
 * franchise owners through an active franchise, the higher rank winning), in
 * a fixed number of queries. Users with no access are absent from the map.
 * For lists that must agree with the guard (the offline grant's staff).
 */
export async function resolveBusinessRoles(
  prisma: MembershipPrisma,
  businessId: string,
  userIds: readonly string[],
  now = new Date(),
): Promise<Map<string, string>> {
  const roles = new Map<string, string>();
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!businessId || ids.length === 0) return roles;

  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: FRANCHISE_OUTLET_SELECT,
  });
  if (!business) return roles;

  const [users, rows] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, banned: true, banExpires: true },
    }),
    prisma.businessUser.findMany({
      where: {
        businessId,
        userId: { in: ids },
        status: 'active',
      },
      select: { userId: true, role: true },
    }),
  ]);

  const franchiseRoles = new Map<string, string>();
  if (business.franchiseId) {
    const franchise = await prisma.franchise.findUnique({
      where: { id: business.franchiseId },
      select: { status: true },
    });
    if (franchise?.status === 'active') {
      const fus = await prisma.franchiseUser.findMany({
        where: {
          franchiseId: business.franchiseId,
          userId: { in: ids },
          status: 'active',
        },
        select: { id: true, userId: true, role: true },
      });
      const areaIds = fus
        .filter((fu) => fu.role === 'area_manager')
        .map((fu) => fu.id);
      const scoped = new Set(
        areaIds.length
          ? (
              await prisma.franchiseUserOutlet.findMany({
                where: {
                  franchiseId: business.franchiseId,
                  businessId,
                  franchiseUserId: { in: areaIds },
                },
                select: { franchiseUserId: true },
              })
            ).map((r) => r.franchiseUserId)
          : [],
      );
      for (const fu of fus) {
        const role = franchiseRoleAtOutlet(fu.role, {
          relation: business.franchiseRelation ?? null,
          hqAccess: business.hqAccess ?? null,
          inAreaScope: scoped.has(fu.id),
        });
        if (role) franchiseRoles.set(fu.userId, role);
      }
    }
  }

  const direct = new Map(rows.map((r) => [r.userId, r.role]));
  // RX-34: a suspended or inactive direct row cuts off non-owner franchise
  // access (see resolveBusinessMembership).
  const mappedOnly = [...franchiseRoles.entries()]
    .filter(([u, r]) => r !== 'franchise_owner' && !direct.has(u))
    .map(([u]) => u);
  if (mappedOnly.length) {
    const suspended = await prisma.businessUser.findMany({
      where: {
        businessId,
        userId: { in: mappedOnly },
        status: { not: 'active' },
      },
      select: { userId: true },
    });
    for (const r of suspended) franchiseRoles.delete(r.userId);
  }
  for (const user of users) {
    if (isUserBanned(user, now)) continue;
    const a = direct.get(user.id);
    const f = franchiseRoles.get(user.id);
    const role =
      a && f ? (getRoleRank(f) > getRoleRank(a) ? f : a) : (a ?? f ?? null);
    if (role) roles.set(user.id, role);
  }
  return roles;
}
