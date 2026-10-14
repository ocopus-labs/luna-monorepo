import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { getRoleRank } from 'src/lib/auth/roles.constants';
import { mapFranchiseRoleToBusinessRole } from '@ocopus/domain';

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
  'businessUser' | 'restaurant' | 'franchiseUser' | 'franchise' | 'user'
>;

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
 * role — or null.
 *
 * Null when the business is in no franchise, the franchise is not `active`
 * (suspended or deleted franchises grant nothing — M1), the user has no
 * active membership in it, or their franchise role confers no location access.
 * Only franchise owners do: franchise `viewer`/`manager` used to resolve to
 * business VIEWER, which was removed (decision 2026-10-07).
 */
export async function resolveFranchiseAccess(
  prisma: Pick<MembershipPrisma, 'franchise' | 'franchiseUser'>,
  userId: string,
  franchiseId: string | null | undefined,
): Promise<{ role: string; permissions: string[] } | null> {
  if (!franchiseId) return null;

  const franchise = await prisma.franchise.findUnique({
    where: { id: franchiseId },
    select: { status: true },
  });
  if (franchise?.status !== 'active') return null;

  const franchiseUser = await prisma.franchiseUser.findFirst({
    where: { userId, franchiseId, status: 'active' },
  });
  if (!franchiseUser) return null;

  const role = mapFranchiseRoleToBusinessRole(franchiseUser.role);
  if (!role) return null;
  // A franchise owner keeps their franchise-level permission list.
  return { role, permissions: franchiseUser.permissions };
}

/** The franchise-mapped role a user holds over a business, or null. */
export async function franchiseRoleForBusiness(
  prisma: Pick<MembershipPrisma, 'restaurant' | 'franchise' | 'franchiseUser'>,
  userId: string,
  businessId: string,
): Promise<string | null> {
  const business = await prisma.restaurant.findUnique({
    where: { id: businessId },
    select: { franchiseId: true },
  });
  const access = await resolveFranchiseAccess(
    prisma,
    userId,
    business?.franchiseId,
  );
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
 *  3. Franchise access counts only through an `active` franchise, and only
 *     for franchise owners, as `franchise_owner` (IDT-13). Other franchise
 *     roles grant no location access.
 *  4. An active direct row and franchise access: the higher-ranked role wins.
 *     Without this a location manager could add the franchise owner as
 *     `staff` and so demote them at that location (H2).
 *  5. A suspended/inactive direct row does not block franchise *owner*
 *     access — otherwise suspending that row locked the franchise owner out of
 *     their own location (H2).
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
    where: { userId, restaurantId: businessId, status: 'active' },
    select: { id: true, role: true, permissions: true },
  });

  const business = await prisma.restaurant.findUnique({
    where: { id: businessId },
    select: { franchiseId: true },
  });
  if (!business) return null;

  const franchise = await resolveFranchiseAccess(
    prisma,
    userId,
    business.franchiseId,
  );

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

  const business = await prisma.restaurant.findUnique({
    where: { id: businessId },
    select: { franchiseId: true },
  });
  if (!business) return roles;

  const [users, rows] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, banned: true, banExpires: true },
    }),
    prisma.businessUser.findMany({
      where: {
        restaurantId: businessId,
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
        select: { userId: true, role: true },
      });
      for (const fu of fus) {
        const role = mapFranchiseRoleToBusinessRole(fu.role);
        if (role) franchiseRoles.set(fu.userId, role);
      }
    }
  }

  const direct = new Map(rows.map((r) => [r.userId, r.role]));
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
