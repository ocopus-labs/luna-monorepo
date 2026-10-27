import {
  featureSwitchedOn,
  canViewTransfers,
  franchiseRoleAtOutlet,
  getRoleRank,
} from '@ocopus/domain';
import type { PrismaService } from 'src/modules/prisma';
import { TenantContext } from 'src/lib/tenant';
import type { HqScope } from 'src/lib/franchise';
import type { HqOutletLinkDto } from './dto/hq-oversight.dto';

/**
 * The business role the HQ caller holds at each outlet of its scope, with
 * the guard's rules (`resolveBusinessMembership`): an active direct
 * `business_users` row and the brand mapping (`franchiseRoleAtOutlet`), the
 * higher rank winning; a suspended direct row cuts off any brand access but
 * a franchise owner's at a company outlet. Area managers' scopes are already
 * their `franchise_user_outlets`, so every outlet in it is "in area scope".
 */
export async function hqOutletRoles(
  prisma: Pick<PrismaService, 'business' | 'businessUser'>,
  scope: Pick<HqScope, 'userId' | 'role'>,
  outlets: ReadonlyArray<{
    businessId: string;
    relation: string;
    hqAccess: string;
  }>,
): Promise<Map<string, { role: string; type: string; slug: string }>> {
  const out = new Map<string, { role: string; type: string; slug: string }>();
  const ids = outlets.map((o) => o.businessId);
  if (!ids.length) return out;
  const [businesses, rows] = await TenantContext.runCrossTenant(() =>
    Promise.all([
      prisma.business.findMany({
        where: { id: { in: ids } },
        select: { id: true, type: true, slug: true },
      }),
      prisma.businessUser.findMany({
        where: { userId: scope.userId, businessId: { in: ids } },
        select: { businessId: true, role: true, status: true },
      }),
    ]),
  );
  const biz = new Map(businesses.map((b) => [b.id, b]));
  for (const o of outlets) {
    const b = biz.get(o.businessId);
    if (!b) continue;
    const mine = rows.filter((r) => r.businessId === o.businessId);
    const active = mine.find((r) => r.status === 'active');
    const brand = franchiseRoleAtOutlet(scope.role, {
      relation: o.relation,
      hqAccess: o.hqAccess,
      inAreaScope: true,
    });
    let role: string | null = null;
    if (active) {
      role =
        brand && getRoleRank(brand) > getRoleRank(active.role)
          ? brand
          : active.role;
    } else if (brand) {
      const suspended = mine.length > 0;
      role = suspended && brand !== 'franchise_owner' ? null : brand;
    }
    if (role) out.set(o.businessId, { role, type: b.type, slug: b.slug });
  }
  return out;
}

/**
 * Links into the outlets' own inventory screens (transfers, purchase
 * orders, payables, reorder): only where the caller reads them there
 * (MANAGER and above, or ACCOUNTANT: `canViewTransfers`, the same set the
 * payables routes allow).
 */
export async function hqOutletLinks(
  prisma: Pick<PrismaService, 'business' | 'businessUser'>,
  scope: Pick<HqScope, 'userId' | 'role'>,
  outlets: ReadonlyArray<{
    businessId: string;
    relation: string;
    hqAccess: string;
  }>,
): Promise<Map<string, HqOutletLinkDto>> {
  const roles = await hqOutletRoles(prisma, scope, outlets);
  const links = new Map<string, HqOutletLinkDto>();
  for (const [id, r] of roles) {
    if (canViewTransfers(r.role)) links.set(id, { type: r.type, slug: r.slug });
  }
  return links;
}

/**
 * RX-45: the outlets whose Books feature (`accounting-ledgers`) is on. HQ
 * reads every outlet's journal (it is kept regardless of the feature), but
 * links into an outlet's own Books only where those screens are on;
 * otherwise the link landed on "Books are turned off" (the RX-44 report).
 */
export async function outletsWithBooks(
  prisma: Pick<PrismaService, 'business'>,
  ids: readonly string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await TenantContext.runCrossTenant(() =>
    prisma.business.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, enabledFeatures: true },
    }),
  );
  return new Set(
    rows
      .filter((b) =>
        featureSwitchedOn('accounting-ledgers', b.enabledFeatures ?? []),
      )
      .map((b) => b.id),
  );
}
