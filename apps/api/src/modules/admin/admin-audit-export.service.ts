import { Prisma, type PlatformAuditLog } from '@prisma/client';
import type { AuditRecord } from 'src/lib/billing';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import {
  IST_DAY_KEY,
  istDateRange,
  istDayEnd,
  istDayStart,
  offsetPage,
} from 'src/lib/admin-list';
import type { PlatformAuditListQueryDto } from './dto/admin-list-queries.dto';
import { maskedActor, scrubbedAuditDetails } from './admin-redaction';
import {
  businessWhere,
  type BusinessListFilters,
} from './admin-businesses.service';
import { userWhere, type UserListFilters } from './admin-users.service';
import {
  subscriptionWhere,
  toSubscriptionRow,
  SUBSCRIPTION_ROW_INCLUDE,
  type SubscriptionListFilters,
} from './admin-subscriptions.service';
import {
  MAX_PAGE_LIMIT,
  adminAudit,
  asJsonRecord,
  cursorArgs,
  livePlansFor,
  nextCursor,
  type AdminContext,
  type AdminDeps,
  type LivePlan,
  type PaginatedResult,
} from './admin-shared';

/** pa15 filters: `from`/`to` are IST days. */
export type PlatformAuditFilters = Omit<
  PlatformAuditListQueryDto,
  'cursor' | 'limit' | 'sortOrder'
>;

/**
 * Tenant audit log filters (console list and export). Both ends are
 * inclusive (CH-4c): `startDate` is the first instant shown, `endDate` the
 * last. Build them from the query with `auditRangeStart`/`auditRangeEnd`.
 */
export interface AuditLogFilters {
  userId?: string;
  resource?: string;
  action?: string;
  startDate?: Date;
  endDate?: Date;
}

/** A query date: `YYYY-MM-DD` as an IST day, else an ISO instant. */
function queryDate(
  v: string | undefined,
  day: (key: string) => Date,
): Date | undefined {
  if (!v) return undefined;
  if (IST_DAY_KEY.test(v)) return day(v);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * The tenant audit range's start (CH-4c): a `YYYY-MM-DD` day starts at
 * 00:00 IST (the platform audit's day, pa15); an instant is used as is.
 */
export function auditRangeStart(v?: string): Date | undefined {
  return queryDate(v, istDayStart);
}

/**
 * The tenant audit range's last included instant (CH-4c): a `YYYY-MM-DD`
 * day covers that whole IST day, the way a date picker's "to" reads; an
 * instant is included itself. The list and the CSV export use the same
 * inclusive bound, so the export holds exactly the rows on screen.
 */
export function auditRangeEnd(v?: string): Date | undefined {
  return queryDate(v, (key) => new Date(istDayEnd(key).getTime() - 1));
}

type Labels = {
  actors: Map<string, string>;
  businesses: Map<string, string>;
};

/** One equality filter, only when the value is set. */
function whenSet<K extends string, V>(key: K, value: V | undefined) {
  return value ? ({ [key]: value } as Record<K, V>) : {};
}

/**
 * The created range the list and the export share: `gte` start, `lte` end,
 * both inclusive (CH-4c; the export used `lt` before).
 */
function createdRange(filters: AuditLogFilters) {
  if (!filters.startDate && !filters.endDate) return {};
  return {
    createdAt: {
      ...whenSet('gte', filters.startDate),
      ...whenSet('lte', filters.endDate),
    },
  };
}

function auditLogWhere(
  filters: AuditLogFilters & { businessId?: string },
): Prisma.AuditLogWhereInput {
  return {
    ...whenSet('userId', filters.userId),
    ...whenSet('resource', filters.resource),
    ...whenSet('action', filters.action),
    ...whenSet('businessId', filters.businessId),
    ...createdRange(filters),
  };
}

function platformAuditWhere(
  filters: PlatformAuditFilters,
): Prisma.PlatformAuditLogWhereInput {
  const created = istDateRange(filters.from, filters.to);
  return {
    ...whenSet('actorUserId', filters.actor),
    ...(filters.action
      ? { action: { startsWith: filters.action } }
      : { NOT: { action: { startsWith: 'admin.read.' } } }),
    ...whenSet('targetType', filters.targetType),
    ...whenSet('targetId', filters.target),
    ...whenSet('businessId', filters.businessId),
    ...(created ? { createdAt: created } : {}),
  };
}

function yesNo(v: boolean | null): string {
  return v ? 'Yes' : 'No';
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function labelOf(map: Map<string, string>, id: string | null) {
  return id ? (map.get(id) ?? null) : null;
}

function jsonCell(v: Prisma.JsonValue): string {
  return v ? JSON.stringify(v) : '';
}

/** A filter value that says nothing (left out of the export audit row). */
function isBlank(v: unknown): boolean {
  return v === undefined || v === null || v === '';
}

/** A filter value as the export audit row records it. */
function auditValue(v: unknown): AuditRecord[string] {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean' || typeof v === 'number') return v;
  return String(v as string).slice(0, 80);
}

function businessExportRow(
  b: {
    id: string;
    name: string;
    type: string;
    status: string;
    createdAt: Date;
    owner: { name: string | null; email: string } | null;
    _count: { orders: number; businessUsers: number };
  },
  plan: LivePlan | undefined,
) {
  return [
    b.name,
    b.type,
    b.owner?.name || b.owner?.email || '',
    plan?.plan ?? 'Free',
    plan?.status ?? '',
    b.status,
    isoDay(b.createdAt),
    b._count.orders,
    b._count.businessUsers,
  ];
}

function subscriptionExportRow(sub: ReturnType<typeof toSubscriptionRow>) {
  return [
    sub.businessName ?? '',
    sub.payerEmailMasked ?? '',
    sub.plan.displayName,
    sub.status,
    sub.source,
    (sub.mrrPaise / 100).toFixed(2),
    sub.currentPeriodEnd ? isoDay(new Date(sub.currentPeriodEnd)) : '',
    sub.dodoSubscriptionId ?? '',
  ];
}

function platformAuditRow(r: PlatformAuditLog, labels: Labels) {
  return {
    id: r.id,
    createdAt: r.createdAt,
    actorUserId: r.actorUserId,
    actorLabel: labelOf(labels.actors, r.actorUserId),
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
    businessId: r.businessId,
    // deprecated wire name until FND-3
    restaurantId: r.businessId,
    businessName: labelOf(labels.businesses, r.businessId),
    reason: r.reason,
    before: asJsonRecord(r.before),
    after: asJsonRecord(r.after),
    impersonationSessionId: r.impersonationSessionId,
    ip: r.ip,
  };
}

function platformAuditExportRow(r: PlatformAuditLog, labels: Labels) {
  return [
    r.createdAt.toISOString(),
    r.actorUserId
      ? (labels.actors.get(r.actorUserId) ?? r.actorUserId)
      : 'System',
    r.action,
    r.targetType,
    r.targetId ?? '',
    labelOf(labels.businesses, r.businessId) ?? '',
    r.reason ?? '',
    jsonCell(r.before),
    jsonCell(r.after),
    r.ip ?? '',
  ];
}

/** Tenant and platform audit lists, and the streamed CSV exports. */
export class AdminAuditExportService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  /**
   * Tenant audit logs, newest first. `page` and `limit` are clamped
   * (CH-4c): page 1..10,000, limit 1..100 (a missing or 0 limit is 50), so
   * a page ≤ 0 can't reach Prisma as a negative `skip`.
   */
  async getAuditLogs(
    page: number = 1,
    limit: number = 50,
    filters: AuditLogFilters = {},
  ): Promise<PaginatedResult<any>> {
    const p = offsetPage(page, limit, 50);
    const where = auditLogWhere(filters);

    const [data, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        skip: p.skip,
        take: p.limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: { id: true, name: true, email: true },
          },
          business: {
            select: { id: true, name: true, slug: true },
          },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      // `businessId` / `business`, plus the deprecated wire names
      // `restaurantId` / `restaurant` until FND-3
      data: data.map(({ business, user, ...log }) => ({
        ...log,
        details: scrubbedAuditDetails(log.details),
        user: maskedActor(user),
        restaurantId: log.businessId,
        business,
        restaurant: business,
      })),
      total,
      page: p.page,
      limit: p.limit,
      totalPages: Math.ceil(total / p.limit),
    };
  }

  /** Businesses in id order, one batch (pa02 export). */
  async exportBusinessesBatch(
    filters: BusinessListFilters,
    cursor: string | null,
    take: number,
  ) {
    const rows = await this.prisma.business.findMany({
      where: businessWhere(filters),
      orderBy: { id: 'asc' },
      take,
      ...cursorArgs(cursor),
      select: {
        id: true,
        name: true,
        type: true,
        status: true,
        createdAt: true,
        owner: { select: { name: true, email: true } },
        _count: { select: { orders: true, businessUsers: true } },
      },
    });
    const plans = await livePlansFor(
      this.prisma,
      rows.map((r) => r.id),
    );
    return {
      rows: rows.map((b) => businessExportRow(b, plans.get(b.id))),
      next: nextCursor(rows, take),
    };
  }

  /** Users in id order, one batch (pa04 export). */
  async exportUsersBatch(
    filters: UserListFilters,
    cursor: string | null,
    take: number,
  ) {
    const rows = await this.prisma.user.findMany({
      where: userWhere(filters),
      orderBy: { id: 'asc' },
      take,
      ...cursorArgs(cursor),
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        emailVerified: true,
        banned: true,
        twoFactorEnabled: true,
        createdAt: true,
        _count: { select: { ownedRestaurants: true, businessUsers: true } },
      },
    });
    return {
      rows: rows.map((u) => [
        u.name ?? '',
        u.email,
        u.role ?? 'user',
        yesNo(u.emailVerified),
        yesNo(u.twoFactorEnabled),
        yesNo(u.banned),
        isoDay(u.createdAt),
        u._count.ownedRestaurants,
        u._count.businessUsers,
      ]),
      next: nextCursor(rows, take),
    };
  }

  /** Subscriptions in id order, one batch (pa06 export; payer masked). */
  async exportSubscriptionsBatch(
    filters: SubscriptionListFilters,
    cursor: string | null,
    take: number,
  ) {
    const rows = await this.prisma.subscription.findMany({
      where: subscriptionWhere(filters),
      orderBy: { id: 'asc' },
      take,
      ...cursorArgs(cursor),
      include: SUBSCRIPTION_ROW_INCLUDE,
    });
    return {
      rows: rows.map((r) => subscriptionExportRow(toSubscriptionRow(r))),
      next: nextCursor(rows, take),
    };
  }

  /** Tenant audit logs in id order, one batch (actor emails masked). */
  async exportAuditLogsBatch(
    filters: AuditLogFilters & { businessId?: string },
    cursor: string | null,
    take: number,
  ) {
    const rows = await this.prisma.auditLog.findMany({
      where: auditLogWhere(filters),
      orderBy: { id: 'asc' },
      take,
      ...cursorArgs(cursor),
      select: {
        id: true,
        createdAt: true,
        action: true,
        resource: true,
        ipAddress: true,
        user: { select: { email: true } },
        business: { select: { name: true } },
      },
    });
    return {
      rows: rows.map((l) => [
        l.createdAt.toISOString(),
        l.user?.email ? maskEmail(l.user.email) : 'System',
        l.action,
        l.resource,
        l.business?.name ?? '',
        l.ipAddress ?? '',
      ]),
      next: nextCursor(rows, take),
    };
  }

  /**
   * Platform audit, cursor-paged on `(createdAt, id)` (pa15), newest first
   * unless `sortOrder=asc`. Admin reads (`admin.read.*`) are hidden unless
   * the action filter asks for them. `total` counts the whole filter.
   */
  async listPlatformAudit(q: PlatformAuditListQueryDto = {}) {
    const take = Math.min(Math.max(q.limit ?? 50, 1), MAX_PAGE_LIMIT);
    const dir = q.sortOrder === 'asc' ? 'asc' : 'desc';
    const where = platformAuditWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.platformAuditLog.findMany({
        where,
        orderBy: [{ createdAt: dir }, { id: dir }],
        take: take + 1,
        ...cursorArgs(q.cursor ?? null),
      }),
      this.prisma.platformAuditLog.count({ where }),
    ]);
    const page = rows.slice(0, take);
    const labels = await this.labelsFor(page);
    return {
      data: page.map((r) => platformAuditRow(r, labels)),
      nextCursor: rows.length > take ? page[page.length - 1].id : null,
      total,
      asOf: new Date(),
    };
  }

  private async labelsFor(
    rows: Array<{ actorUserId: string | null; businessId: string | null }>,
  ): Promise<Labels> {
    const actorIds = [
      ...new Set(rows.map((r) => r.actorUserId).filter(Boolean)),
    ] as string[];
    const businessIds = [
      ...new Set(rows.map((r) => r.businessId).filter(Boolean)),
    ] as string[];
    const [users, businesses] = await Promise.all([
      actorIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: actorIds } },
            select: { id: true, name: true, email: true },
          })
        : Promise.resolve([]),
      businessIds.length
        ? this.prisma.business.findMany({
            where: { id: { in: businessIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
    ]);
    return {
      actors: new Map(
        users.map((u) => [u.id, u.name || maskEmail(u.email)] as const),
      ),
      businesses: new Map(businesses.map((b) => [b.id, b.name] as const)),
    };
  }

  /** Platform audit in id order, one batch (pa15 "Export filtered"). */
  async exportPlatformAuditBatch(
    filters: PlatformAuditFilters,
    cursor: string | null,
    take: number,
  ) {
    const rows = await this.prisma.platformAuditLog.findMany({
      where: platformAuditWhere(filters),
      orderBy: { id: 'asc' },
      take,
      ...cursorArgs(cursor),
    });
    const labels = await this.labelsFor(rows);
    return {
      rows: rows.map((r) => platformAuditExportRow(r, labels)),
      next: nextCursor(rows, take),
    };
  }

  /** A platform audit row for an export (who exported what, not the rows). */
  auditExport(
    ctx: AdminContext,
    what: string,
    filters: Record<string, unknown>,
  ) {
    const after: AuditRecord = {};
    for (const [k, v] of Object.entries(filters)) {
      if (isBlank(v)) continue;
      // Free-text search can be an email or phone: record that one was used.
      if (k === 'search') {
        after.hasSearch = true;
        continue;
      }
      after[k] = auditValue(v);
    }
    return adminAudit(this.prisma, ctx, {
      action: `admin.export.${what}`,
      targetType: 'platform_settings',
      targetId: what,
      after,
    });
  }
}
