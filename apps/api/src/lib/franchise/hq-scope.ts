import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from 'src/modules/prisma';
import { TenantContext } from 'src/lib/tenant';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import {
  outletCoverage,
  summarizeCoverage,
  type CoverageState,
  type CoverageSummary,
} from 'src/lib/billing';
import { FRANCHISE_ROLES, franchiseRoleSeesMoney } from './franchise-roles';

/** One outlet an HQ caller may read, with the lower bound of what they see. */
export interface HqOutlet {
  businessId: string;
  name: string;
  slug: string;
  status: string;
  /** RX-08 `business_kind`: `store`, `warehouse`, … (RX-37 HQ stock). */
  kind: string;
  currency: string;
  /** The outlet's own clock (UTC when its stored zone is invalid). */
  timeZone: string;
  relation: 'company' | 'franchisee';
  hqAccess: 'console' | 'manager';
  /**
   * When the outlet joined the franchise: HQ never sees its data from before
   * (franchise-plan §2.1). A missing stamp reads as "now" (fail closed).
   */
  joinedAt: Date;
  /** Whether money fields may be shown for this outlet to this caller. */
  money: boolean;
  /**
   * RX-36 Enterprise coverage (`outletCoverage`): `covered` and `grace`
   * outlets are reported, `uncovered` ones are listed as "Not on Enterprise"
   * with no figures. Only `covered` ones make HQ writable.
   */
  coverage: CoverageState;
  /** While in grace: when HQ stops reading it. */
  graceUntil: Date | null;
}

export interface HqScope {
  franchiseId: string;
  userId: string;
  /** The caller's stored franchise role (legacy `manager` included). */
  role: string;
  outlets: HqOutlet[];
  /** `outlets`' ids, in the same order. */
  ids: string[];
  byId: ReadonlyMap<string, HqOutlet>;
  /** Coverage counts over `outlets`; `writable` = at least one covered. */
  coverage: CoverageSummary;
  /** Outlets HQ reads report on (covered or in grace), in order. */
  reportable: HqOutlet[];
  /** Outlets shown as "Not on Enterprise" (no figures), in order. */
  uncovered: HqOutlet[];
  /**
   * `from` raised to the outlet's join instant, or null when the outlet is
   * not in scope. Every HQ read of outlet rows clips with this.
   */
  clip(businessId: string, from: Date): Date | null;
}

export interface HqScopeOptions {
  /** Caller-supplied outlet ids: intersected with the scope, never trusted. */
  businessIds?: readonly string[];
  /** Roles allowed; default every member role (`FRANCHISE_ROLES.MEMBER`). */
  roles?: readonly string[];
  /** Only `active` outlets (reports); default every outlet not deleted. */
  activeOnly?: boolean;
  now?: Date;
}

export type HqScopePrisma = Pick<
  PrismaService,
  | 'franchise'
  | 'franchiseUser'
  | 'franchiseUserOutlet'
  | 'business'
  | 'subscription'
  | 'subscriptionPlan'
  | 'businessFeatureGrant'
>;

function asRelation(v: string | null): HqOutlet['relation'] {
  return v === 'franchisee' ? 'franchisee' : 'company';
}

function asHqAccess(
  relation: HqOutlet['relation'],
  v: string | null,
): HqOutlet['hqAccess'] {
  if (v === 'manager' || v === 'console') return v;
  return relation === 'company' ? 'manager' : 'console';
}

/**
 * RX-34 `hqScope(franchiseId, userId)` (franchise-plan §4 "Isolation"): the
 * one way an HQ read learns which outlets it may touch.
 *
 * - The franchise must be `active` (403 `FRANCHISE_INACTIVE`) and the caller
 *   an active member in one of `roles` (403 `FRANCHISE_ACCESS_DENIED` /
 *   `ROLE_REQUIRED`), the same codes as `FranchiseService`.
 * - Owners and viewers see every outlet of the franchise; an `area_manager`
 *   only the outlets in its `franchise_user_outlets` (and still in the
 *   franchise).
 * - Caller-supplied `businessIds` are intersected; an id outside the scope is
 *   dropped, never an error that would confirm it exists.
 * - Each outlet carries `joinedAt`: callers clip every row at it (`clip`).
 *
 * Cross-tenant by design (it reads several businesses' rows), so it runs
 * inside `TenantContext.runCrossTenant`, after the membership check. A
 * franchisee outlet with `hq_access = console` stays in scope: the console
 * (sales, menu, audit from the join on) is exactly what its owner agreed HQ
 * sees; the console never grants outlet access (`franchiseRoleAtOutlet`).
 *
 * Coverage (RX-36): each outlet carries its own Enterprise coverage
 * (`outletCoverage`, batched). Reads report `scope.reportable` and list
 * `scope.uncovered`; writes check `scope.coverage.writable`.
 */
export async function hqScope(
  prisma: HqScopePrisma,
  franchiseId: string,
  userId: string,
  opts: HqScopeOptions = {},
): Promise<HqScope> {
  const roles = opts.roles ?? FRANCHISE_ROLES.MEMBER;
  const now = opts.now ?? new Date();

  return TenantContext.runCrossTenant(async () => {
    const franchise = await prisma.franchise.findUnique({
      where: { id: franchiseId },
      select: { status: true },
    });
    if (franchise?.status !== 'active') {
      throw new ForbiddenException({
        code: 'FRANCHISE_INACTIVE',
        message: 'This franchise is not active.',
      });
    }
    const member = await prisma.franchiseUser.findFirst({
      where: { franchiseId, userId, status: 'active' },
      select: { id: true, role: true },
    });
    if (!member) {
      throw new ForbiddenException({
        code: 'FRANCHISE_ACCESS_DENIED',
        message: 'You do not have access to this franchise',
      });
    }
    if (!roles.includes(member.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'You do not have permission to perform this action',
        details: { requiredRoles: roles },
      });
    }

    let allowed: Set<string> | null = null;
    if (member.role === 'area_manager') {
      const rows = await prisma.franchiseUserOutlet.findMany({
        where: { franchiseId, franchiseUserId: member.id },
        select: { businessId: true },
      });
      allowed = new Set(rows.map((r) => r.businessId));
    }
    if (opts.businessIds) {
      const asked = new Set(opts.businessIds);
      allowed = allowed
        ? new Set([...allowed].filter((id) => asked.has(id)))
        : asked;
    }
    if (allowed && allowed.size === 0) {
      return build(franchiseId, userId, member.role, []);
    }

    const businesses = await prisma.business.findMany({
      where: {
        franchiseId,
        ...(opts.activeOnly
          ? { status: 'active' }
          : { status: { not: 'deleted' } }),
        ...(allowed ? { id: { in: [...allowed] } } : {}),
      },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        businessKind: true,
        currency: true,
        timezone: true,
        franchiseRelation: true,
        hqAccess: true,
        franchiseJoinedAt: true,
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const money = franchiseRoleSeesMoney(member.role);
    const coverage = await outletCoverage(
      prisma,
      businesses.map((b) => b.id),
      now,
    );
    const outlets = businesses.map((b): HqOutlet => {
      const relation = asRelation(b.franchiseRelation);
      const c = coverage.get(b.id);
      return {
        businessId: b.id,
        name: b.name,
        slug: b.slug,
        status: b.status,
        kind: b.businessKind ?? 'store',
        currency: b.currency,
        timeZone: isValidTimeZone(b.timezone) ? b.timezone : 'UTC',
        relation,
        hqAccess: asHqAccess(relation, b.hqAccess),
        joinedAt: b.franchiseJoinedAt ?? now,
        money,
        coverage: c?.state ?? 'uncovered',
        graceUntil: c?.graceUntil ?? null,
      };
    });
    return build(franchiseId, userId, member.role, outlets);
  });
}

function build(
  franchiseId: string,
  userId: string,
  role: string,
  outlets: HqOutlet[],
): HqScope {
  const byId = new Map(outlets.map((o) => [o.businessId, o]));
  return {
    franchiseId,
    userId,
    role,
    outlets,
    ids: outlets.map((o) => o.businessId),
    byId,
    coverage: summarizeCoverage(outlets.map((o) => ({ state: o.coverage }))),
    reportable: outlets.filter((o) => o.coverage !== 'uncovered'),
    uncovered: outlets.filter((o) => o.coverage === 'uncovered'),
    clip(businessId: string, from: Date): Date | null {
      const o = byId.get(businessId);
      if (!o) return null;
      return from < o.joinedAt ? o.joinedAt : from;
    },
  };
}
