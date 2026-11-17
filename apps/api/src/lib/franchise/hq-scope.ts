import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from 'src/modules/prisma';
import { TenantContext } from 'src/lib/tenant';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import {
  hqWritable,
  outletCoverage,
  summarizeCoverage,
  type CoverageScope,
  type CoverageState,
  type CoverageSummary,
} from 'src/lib/billing';
import { FRANCHISE_ROLES, franchiseRoleSeesMoney } from './franchise-roles';
import { effectiveVisibleFrom } from './visible-from';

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
   * When the outlet joined the franchise. A missing stamp reads as "now"
   * (fail closed).
   */
  joinedAt: Date;
  /**
   * ML-1: the earliest instant HQ reads at this outlet; every clip uses it.
   * The franchise owner's own outlet: `franchise_visible_from`, never before
   * its current owner's time (`GREATEST(created_at, owner_since)`); anyone
   * else's: `joinedAt`, whatever the column says (`effectiveVisibleFrom`).
   */
  visibleFrom: Date;
  /**
   * When the outlet's business was created (CQ-25): a join well after it
   * means the outlet had a life before the brand, which the clip hides.
   */
  createdAt: Date;
  /** Whether money fields may be shown for this outlet to this caller. */
  money: boolean;
  /**
   * RX-36 HQ coverage (`outletCoverage`; pricing v4: Enterprise, or Growth+ for a founder's outlet): `covered` and `grace`
   * outlets are reported, `uncovered` ones are listed as "Not on Enterprise"
   * with no figures. Only `covered` ones make HQ writable.
   */
  coverage: CoverageState;
  /**
   * Pricing v4: what covers it (`franchise` = Enterprise, `company` = a
   * founder's outlet on Growth+); null unless covered.
   */
  coverageScope: CoverageScope | null;
  /** Pricing v4: a founder-owned company outlet (`companyOutletIds`). */
  companyOutlet: boolean;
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
   * `from` raised to the outlet's `visibleFrom`, or null when the outlet is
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

/** What `hqScope` reads of each outlet's business row. */
const SCOPE_BUSINESS_SELECT = {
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
  franchiseVisibleFrom: true,
  ownerId: true,
  ownerSince: true,
  createdAt: true,
} as const;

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
 * - Each outlet carries `visibleFrom` (ML-1): callers clip every row at it
 *   (`clip`). It is the join, except for the franchise owner's own outlets,
 *   which HQ reads from their first day unless the owner turned that off.
 *
 * Cross-tenant by design (it reads several businesses' rows), so it runs
 * inside `TenantContext.runCrossTenant`, after the membership check. A
 * franchisee outlet with `hq_access = console` stays in scope: the console
 * (sales, menu, audit from the join on) is exactly what its owner agreed HQ
 * sees; the console never grants outlet access (`franchiseRoleAtOutlet`).
 *
 * Coverage (RX-36): each outlet carries its own HQ coverage (pricing v4: Enterprise, or Growth+ for a founder's outlet)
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
      select: { status: true, ownerId: true },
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
      select: SCOPE_BUSINESS_SELECT,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const money = franchiseRoleSeesMoney(member.role);
    const coverage = await outletCoverage(
      prisma,
      businesses.map((b) => b.id),
      now,
    );
    const outlets = businesses.map((b) =>
      toHqOutlet(
        { ...b, franchiseOwnerId: franchise.ownerId },
        coverage.get(b.id),
        money,
        now,
      ),
    );
    return build(franchiseId, userId, member.role, outlets);
  });
}

/** One business row of the scope read as an `HqOutlet`. */
function toHqOutlet(
  b: {
    id: string;
    name: string;
    slug: string;
    status: string;
    businessKind: string | null;
    currency: string;
    timezone: string;
    franchiseRelation: string | null;
    hqAccess: string | null;
    franchiseJoinedAt: Date | null;
    franchiseVisibleFrom?: Date | null;
    ownerId?: string | null;
    ownerSince?: Date | null;
    /** The franchise's founding owner (ML-1 "same owner"). */
    franchiseOwnerId?: string | null;
    createdAt?: Date | null;
  },
  c:
    | {
        state: CoverageState;
        scope?: CoverageScope | null;
        company?: boolean;
        graceUntil: Date | null;
      }
    | undefined,
  money: boolean,
  now: Date,
): HqOutlet {
  const relation = asRelation(b.franchiseRelation);
  const joinedAt = b.franchiseJoinedAt ?? now;
  // A row without the stamp (never in the schema) reads as joined at creation.
  const createdAt = b.createdAt ?? joinedAt;
  const visibleFrom = effectiveVisibleFrom(
    {
      ownerId: b.ownerId,
      franchiseOwnerId: b.franchiseOwnerId,
      joinedAt,
      visibleFrom: b.franchiseVisibleFrom ?? null,
      createdAt,
      ownerSince: b.ownerSince,
    },
    now,
  );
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
    joinedAt,
    visibleFrom,
    createdAt,
    money,
    coverage: c?.state ?? 'uncovered',
    coverageScope: c?.scope ?? null,
    companyOutlet: c?.company === true,
    graceUntil: c?.graceUntil ?? null,
  };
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
    coverage: {
      ...summarizeCoverage(outlets.map((o) => ({ state: o.coverage }))),
      // Pricing v4 H1: with franchisees in the brand, only an Enterprise
      // (franchise-scope) outlet makes HQ writable.
      writable: hqWritable(
        outlets.map((o) => ({ state: o.coverage, scope: o.coverageScope })),
        outlets.some((o) => !o.companyOutlet),
      ),
    },
    reportable: outlets.filter((o) => o.coverage !== 'uncovered'),
    uncovered: outlets.filter((o) => o.coverage === 'uncovered'),
    clip(businessId: string, from: Date): Date | null {
      const o = byId.get(businessId);
      if (!o) return null;
      return from < o.visibleFrom ? o.visibleFrom : from;
    },
  };
}

/**
 * A business created this close to its join came into being as the outlet
 * (create outlet sets both stamps in one write): it has no life before the
 * brand, so no note is owed.
 */
export const JOINED_AT_CREATION_MS = 60_000;

/**
 * CQ-25: a report note that an outlet is counted only from its join
 * (franchise-plan §2.1). Says what the clip already does; it never changes
 * what is counted.
 */
export interface HqCountingFrom {
  businessId: string;
  name: string;
  relation: 'company' | 'franchisee';
  /** The join instant (ISO). */
  joinedAt: string;
  /** The outlet's clock (IANA). */
  timeZone: string;
  /** The first local day counted (`YYYY-MM-DD`, the outlet's clock). */
  from: string;
  /**
   * `instant`: counted from the join itself (sales); `books`: from the
   * first whole books day (`firstBooksDay`).
   */
  clip: 'instant' | 'books';
}

/**
 * The outlets a report would read from before their join, so it counts them
 * from the join instead (`clip` / `firstBooksDay` already do that). An
 * outlet created as it joined has nothing before, so it gets no note; nor
 * does one HQ reads from its first day (ML-1, `visibleFrom` = creation).
 * `readFrom` is where the report starts for the outlet; `firstDay` the first
 * local day the report counts it.
 */
export function countingFromNotes(
  rows: ReadonlyArray<{
    outlet: Pick<
      HqOutlet,
      | 'businessId'
      | 'name'
      | 'relation'
      | 'joinedAt'
      | 'visibleFrom'
      | 'createdAt'
      | 'timeZone'
    >;
    readFrom: Date;
    firstDay: string;
    clip: HqCountingFrom['clip'];
  }>,
): HqCountingFrom[] {
  return rows.flatMap(({ outlet: o, readFrom, firstDay, clip }) =>
    o.visibleFrom > readFrom &&
    o.visibleFrom.getTime() - o.createdAt.getTime() > JOINED_AT_CREATION_MS
      ? [
          {
            businessId: o.businessId,
            name: o.name,
            relation: o.relation,
            joinedAt: o.joinedAt.toISOString(),
            timeZone: o.timeZone,
            from: firstDay,
            clip,
          },
        ]
      : [],
  );
}
