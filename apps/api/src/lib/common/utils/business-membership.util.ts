import type { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  USER_ROLES,
  getRoleRank,
  getRolePermissions,
} from 'src/lib/auth/roles.constants';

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

/**
 * The business role a franchise membership confers at each of the franchise's
 * locations.
 *
 * `FranchiseUser.role` is a *franchise* vocabulary (`franchise_owner`,
 * `manager`, `viewer`), and franchise `manager`/`viewer` are documented as
 * read-only at the location level (`FRANCHISE_ROLES` in franchise.service.ts).
 * This used to pass the franchise role through verbatim, which made a
 * franchise `manager` a business MANAGER at every location — settings writes,
 * team invites, discounts. Only `franchise_owner` carries write access; every
 * other franchise role, and anything unrecognised, is a VIEWER.
 */
export function mapFranchiseRoleToBusinessRole(franchiseRole: string): string {
  return franchiseRole === USER_ROLES.FRANCHISE_OWNER
    ? USER_ROLES.FRANCHISE_OWNER
    : USER_ROLES.VIEWER;
}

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
 * True when the user has a direct membership row in the business that is not
 * active (suspended / inactive).
 */
export async function hasInactiveDirectMembership(
  prisma: Pick<PrismaService, 'businessUser'>,
  userId: string,
  businessId: string,
): Promise<boolean> {
  const row = await prisma.businessUser.findFirst({
    where: { userId, restaurantId: businessId, status: { not: 'active' } },
    select: { id: true },
  });
  return !!row;
}

/**
 * The franchise membership a user holds over a business, mapped to a business
 * role — or null.
 *
 * Null when the business is in no franchise, the franchise is not `active`
 * (suspended or deleted franchises grant nothing — M1), or the user has no
 * active membership in it.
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
  return {
    role,
    // A franchise owner keeps their franchise-level list; a mapped viewer gets
    // exactly the viewer defaults, whatever the franchise row says.
    permissions:
      role === USER_ROLES.FRANCHISE_OWNER
        ? franchiseUser.permissions
        : getRolePermissions(USER_ROLES.VIEWER),
  };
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
 *  3. Franchise access counts only through an `active` franchise, and maps to
 *     `franchise_owner` or `viewer` (IDT-13).
 *  4. An active direct row and franchise access: the higher-ranked role wins.
 *     Without this a location manager could add the franchise owner as
 *     `staff` and so demote them at that location (H2).
 *  5. A suspended/inactive direct row blocks franchise *viewer* access, but
 *     not franchise *owner* access — otherwise suspending that row locked the
 *     franchise owner out of their own location (H2).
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

  if (
    franchise.role !== USER_ROLES.FRANCHISE_OWNER &&
    (await hasInactiveDirectMembership(prisma, userId, businessId))
  ) {
    return null;
  }

  return {
    role: franchise.role,
    permissions: franchise.permissions,
    franchiseAccess: true,
  };
}
