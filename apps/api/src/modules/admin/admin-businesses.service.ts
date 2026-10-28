import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NON_MONEY_PAYMENT_METHODS, RETENTION } from '@ocopus/domain';
import { withoutSecrets } from 'src/lib/common/utils/business-settings.util';
import { invalidateBusinessAccess } from 'src/lib/common';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import { LIVE_STATUSES, hasGatewaySubscription } from 'src/lib/billing';
import {
  column,
  istDateRange,
  offsetPage,
  offsetResult,
  searchText,
  snapshotAt,
  sortOrderBy,
  type OffsetResult,
} from 'src/lib/admin-list';
import { countCatalogItems } from 'src/modules/catalog';
import {
  BulkBusinessAction,
  type BulkBusinessActionDto,
} from './dto/bulk-business-action.dto';
import type { AdminUpdateBusinessDto } from './dto/admin-update.dto';
import type { AdminBusinessListQueryDto } from './dto/admin-list-queries.dto';
import {
  LOOKS_LIKE_ID,
  adminAudit,
  asRecord,
  freePlan,
  livePlansFor,
  type AdminContext,
  type AdminDeps,
  type BusinessId,
} from './admin-shared';

/** pa02 filters (the list DTO without paging and sort). */
export type BusinessListFilters = Omit<
  AdminBusinessListQueryDto,
  'page' | 'limit' | 'asOf' | 'sortBy' | 'sortOrder'
>;

/** Sort allowlist → Prisma `orderBy` (the DTO rejects anything else). */
const BUSINESS_SORT = {
  createdAt: column('createdAt'),
  updatedAt: column('updatedAt'),
  name: column('name'),
  status: column('status'),
  type: column('type'),
} as const;

const BUSINESS_DETAIL_SELECT = {
  id: true,
  name: true,
  logo: true,
  slug: true,
  type: true,
  status: true,
  description: true,
  createdAt: true,
  updatedAt: true,
  featureGraceExpiresAt: true,
  legalHoldUntil: true,
  // Members: role and status; emails masked (BE-PA-21).
  businessUsers: {
    select: {
      id: true,
      role: true,
      status: true,
      createdAt: true,
      user: { select: { id: true, name: true, email: true } },
    },
    take: 100,
  },
  owner: {
    select: { id: true, name: true, email: true, createdAt: true },
  },
  // This business's own subscription rows (per-business billing).
  subscriptions: {
    include: {
      plan: { select: { id: true, slug: true, displayName: true } },
    },
    orderBy: { createdAt: 'desc' as const },
    take: 5,
  },
  _count: {
    select: {
      orders: true,
      payments: true,
      tables: true,
      inventoryItems: true,
      expenses: true,
      businessUsers: true,
    },
  },
} satisfies Prisma.BusinessSelect;

type BusinessDetailRow = Prisma.BusinessGetPayload<{
  select: typeof BUSINESS_DETAIL_SELECT;
}>;

type BusinessDetailSubscription = BusinessDetailRow['subscriptions'][number];

/** The closing-period columns an admin closure sets (compliance PR-3). */
export function closingColumns(adminId: string, now: Date) {
  return {
    closingRequestedAt: now,
    closingRequestedBy: adminId,
    closingSource: 'admin',
    closingPurgeAfter: new Date(
      now.getTime() + RETENTION.businessClosingDays * 86_400_000,
    ),
  };
}

const CLOSING_CLEARED = {
  closingRequestedAt: null,
  closingRequestedBy: null,
  closingSource: null,
  closingPurgeAfter: null,
};

/**
 * The closing columns a status change writes (compliance PR-3, 30-day
 * closing). Leaving `deleted` ends the closing period. Entering it from a
 * live status starts one, as an admin closure. A business that is already
 * `deleted` keeps what it has (CH-4c): one inside its closing period keeps
 * its dates; one deleted before PR-3 (no `closingPurgeAfter`) keeps the
 * legacy clock the offboarding sweep reads; an offboarded one (guest data
 * erased) is final. Before CH-4c the last two got a fresh 30-day period.
 */
function closingFor(
  status: string,
  previous: { status: string },
  adminId: string,
) {
  if (status !== 'deleted') return { ...CLOSING_CLEARED };
  return previous.status === 'deleted'
    ? {}
    : closingColumns(adminId, new Date());
}

/**
 * Whether a status change leaves the row as it is (CH-4c): `deleted` set
 * again on a deleted business. Writing it anyway would bump `updatedAt`,
 * which is the closing clock of a business deleted before PR-3.
 */
function keepsDeletedRow(status: string, previous: { status: string }) {
  return status === 'deleted' && previous.status === 'deleted';
}

/**
 * Compliance PR-3: an offboarded business's guest data is gone; it can't
 * come back.
 */
function assertRestorable(
  previous: { piiErasedAt: Date | null },
  status: string,
) {
  if (previous.piiErasedAt && status !== 'deleted') {
    throw new ConflictException({
      code: 'BUSINESS_CLOSING_ENDED',
      message:
        'This business was offboarded and its guest data erased; it cannot be restored.',
    });
  }
}

/** The tenant audit columns of an admin action on a business. */
function tenantAuditRow(
  ctx: AdminContext,
  businessId: BusinessId,
  action: string,
  details: Prisma.InputJsonValue,
) {
  return {
    businessId,
    userId: ctx.adminId,
    action,
    resource: 'business',
    resourceId: businessId,
    details,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
  };
}

/** One JSON column merged into the stored object instead of replacing it. */
function mergedJson(stored: unknown, patch: object): Prisma.InputJsonValue {
  return { ...asRecord(stored), ...patch } as Prisma.InputJsonValue;
}

/** The columns an admin edit writes: only the fields the request names. */
function businessEditData(
  current: { address: unknown; contact: unknown },
  dto: AdminUpdateBusinessDto,
): Prisma.BusinessUpdateInput {
  const data: Prisma.BusinessUpdateInput = {};
  if (dto.name !== undefined) data.name = dto.name;
  if (dto.description !== undefined) data.description = dto.description;
  if (dto.address !== undefined) {
    data.address = mergedJson(current.address, dto.address);
  }
  if (dto.contact !== undefined) {
    data.contact = mergedJson(current.contact, dto.contact);
  }
  return data;
}

function isLive(sub: { status: string }): boolean {
  return (LIVE_STATUSES as readonly string[]).includes(sub.status);
}

function detailSubscription(sub: BusinessDetailSubscription) {
  return {
    id: sub.id,
    status: sub.status,
    source: sub.source,
    plan: sub.plan,
    currentPeriodEnd: sub.currentPeriodEnd,
    trialEnd: sub.trialEnd,
    compUntil: sub.compUntil,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    // Gateway-billed (Dodo or Razorpay); the field name stays for the
    // admin contract until the drawer shows the gateway (WEB-RZP-10).
    hasDodoSubscription: hasGatewaySubscription(sub),
    createdAt: sub.createdAt,
    endedAt: sub.endedAt,
  };
}

function detailMember(m: BusinessDetailRow['businessUsers'][number]) {
  return {
    ...m,
    user: m.user
      ? { id: m.user.id, name: m.user.name, email: maskEmail(m.user.email) }
      : null,
  };
}

/** pa02 search over name, slug, owner email, or the id itself. */
function businessSearchWhere(search: string): Prisma.BusinessWhereInput[] {
  return [
    { name: { contains: search, mode: 'insensitive' } },
    { slug: { contains: search, mode: 'insensitive' } },
    { owner: { email: { contains: search, mode: 'insensitive' } } },
    ...(LOOKS_LIKE_ID.test(search) ? [{ id: search }] : []),
  ];
}

/** pa02 plan / billing-status facet: a live (or that status) subscription. */
function businessBillingWhere(
  filters: BusinessListFilters,
): Prisma.BusinessWhereInput['subscriptions'] {
  return {
    some: {
      status: filters.billingStatus
        ? filters.billingStatus
        : { in: [...LIVE_STATUSES] },
      ...(filters.plan ? { plan: { slug: filters.plan } } : {}),
    },
  };
}

/**
 * pa02 filters: status (incl. deleted), type, plan, billing status, created
 * in an IST date range, and search over name, slug, owner email or the id.
 */
export function businessWhere(
  filters: BusinessListFilters,
): Prisma.BusinessWhereInput {
  const where: Prisma.BusinessWhereInput = {};
  if (filters.status) where.status = filters.status;
  if (filters.type) where.type = filters.type;
  const created = istDateRange(filters.from, filters.to);
  if (created) where.createdAt = created;
  const search = searchText(filters.search);
  if (search) where.OR = businessSearchWhere(search);
  if (filters.plan || filters.billingStatus) {
    where.subscriptions = businessBillingWhere(filters);
  }
  return where;
}

/** Business list, detail and status/edit/delete for the platform console. */
export class AdminBusinessesService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  /**
   * pa02: newest first by default; sort from an allowlist with `id` as the
   * tie-breaker; `asOf` pins the snapshot so paging doesn't repeat rows.
   */
  async listAllBusinesses(
    q: AdminBusinessListQueryDto = {},
  ): Promise<OffsetResult<any>> {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);
    const where: Prisma.BusinessWhereInput = {
      AND: [businessWhere(q), { createdAt: { lte: asOf } }],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      BUSINESS_SORT,
      'createdAt',
    ) as Prisma.BusinessOrderByWithRelationInput[];

    const [data, total] = await Promise.all([
      this.prisma.business.findMany({
        where,
        skip: p.skip,
        take: p.limit,
        orderBy,
        include: {
          owner: {
            select: { id: true, name: true, email: true },
          },
          _count: {
            select: {
              orders: true,
              businessUsers: true,
              tables: true,
            },
          },
        },
      }),
      this.prisma.business.count({ where }),
    ]);

    const plans = await livePlansFor(
      this.prisma,
      data.map((b) => b.id),
    );
    return offsetResult(
      // Platform staff don't need the tenants' gateway secrets either.
      data.map((b) => ({
        ...withoutSecrets(b),
        billing: plans.get(b.id) ?? freePlan(),
      })),
      total,
      p,
      asOf,
    );
  }

  /** Recent orders, completed payments per currency and live menu items. */
  private detailReads(id: BusinessId) {
    return Promise.all([
      this.prisma.order.findMany({
        where: { businessId: id },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          orderNumber: true,
          status: true,
          paymentStatus: true,
          currency: true,
          createdAt: true,
        },
      }),
      // Completed payments, per currency (never one sum across currencies).
      this.prisma.payment.groupBy({
        by: ['currency'],
        where: {
          businessId: id,
          status: 'completed',
          deletedAt: null,
          // ORD-5: return credit is not money taken.
          method: { notIn: [...NON_MONEY_PAYMENT_METHODS] },
        },
        _sum: { amount: true },
      }),
      // "Menu items": the live items of its catalog (CAT-6). `_count` of
      // the `menuItems` relation counted catalog heads (one per business).
      countCatalogItems(this.prisma, id),
    ]);
  }

  /**
   * Business detail for the console. A read of tenant data: one
   * `admin.read.business` platform audit row per call (§8).
   */
  async getBusinessDetails(id: BusinessId, ctx: AdminContext): Promise<any> {
    const business = await this.prisma.business.findUnique({
      where: { id },
      select: BUSINESS_DETAIL_SELECT,
    });

    if (!business) {
      return null;
    }

    const [recentOrders, revenue, menuItems] = await this.detailReads(id);

    await adminAudit(this.prisma, ctx, {
      action: 'admin.read.business',
      targetType: 'business',
      targetId: id,
      businessId: id,
    });

    const live = business.subscriptions.find(isLive);
    return {
      ...business,
      _count: { ...business._count, menuItems },
      businessUsers: business.businessUsers.map(detailMember),
      subscriptions: business.subscriptions.map(detailSubscription),
      liveSubscriptionId: live?.id ?? null,
      recentOrders,
      completedPayments: revenue.map((r) => ({
        currency: r.currency,
        amount: Number(r._sum.amount ?? 0).toFixed(2),
      })),
    };
  }

  async updateBusinessStatus(
    id: BusinessId,
    status: string,
    ctx: AdminContext,
    reason?: string,
  ): Promise<any> {
    const business = await this.prisma.$transaction(async (tx) => {
      // FOR UPDATE: the offboarding erase holds this row lock, so a restore
      // can't land on top of it.
      await tx.$queryRaw`SELECT "id" FROM "businesses" WHERE "id" = ${id} FOR UPDATE`;
      const previous = await tx.business.findUnique({
        where: { id },
        select: { status: true, piiErasedAt: true },
      });
      if (!previous) throw new NotFoundException('Business not found');
      assertRestorable(previous, status);
      const business = keepsDeletedRow(status, previous)
        ? await tx.business.findUniqueOrThrow({ where: { id } })
        : await tx.business.update({
            where: { id },
            data: { status, ...closingFor(status, previous, ctx.adminId) },
          });

      await tx.auditLog.create({
        data: tenantAuditRow(ctx, id, 'business.status_update', {
          status,
          previousStatus: previous.status,
        }),
      });
      await adminAudit(tx, ctx, {
        action: 'admin.business.status_update',
        targetType: 'business',
        targetId: id,
        businessId: id,
        reason: reason ?? null,
        before: { status: previous.status },
        after: { status },
      });

      return withoutSecrets(business);
    });

    // BusinessAccessGuard reads status from the cached features entry; without
    // this a suspension (or restore) waited out the 5-minute TTL (IDT-03).
    await invalidateBusinessAccess(this.deps.cacheManager, this.prisma, id);
    return withoutSecrets(business);
  }

  /**
   * Admin edit of a business's name, description, address and contact.
   * `settings` is not editable here (BE-PA-22): it holds payment credentials
   * and tax config, which only the owner changes, through their own routes.
   * Address and contact merge into the stored objects instead of replacing
   * them.
   */
  async adminUpdateBusiness(
    id: BusinessId,
    dto: AdminUpdateBusinessDto,
    ctx: AdminContext,
  ): Promise<any> {
    const business = await this.prisma.$transaction(async (tx) => {
      const current = await tx.business.findUnique({
        where: { id },
        select: { address: true, contact: true },
      });
      if (!current) throw new NotFoundException('Business not found');
      const data = businessEditData(current, dto);
      const fields = Object.keys(data);
      if (fields.length === 0) {
        throw new BadRequestException('No fields to update');
      }
      const updated = await tx.business.update({ where: { id }, data });
      await tx.auditLog.create({
        data: tenantAuditRow(ctx, id, 'admin.update_business', {
          updatedFields: fields,
        }),
      });
      await adminAudit(tx, ctx, {
        action: 'admin.business.update',
        targetType: 'business',
        targetId: id,
        businessId: id,
        after: { updatedFields: fields },
      });
      return updated;
    });

    await invalidateBusinessAccess(this.deps.cacheManager, this.prisma, id);
    this.deps.logger.log(`Admin ${ctx.adminId} updated business ${id}`);
    return withoutSecrets(business);
  }

  /**
   * Admin closure (compliance PR-3): starts the same 30-day closing period
   * as an owner's (exports open), but only an admin can cancel it. A
   * business that is already deleted is left as it is (CH-4c, see
   * `closingFor`); the attempt is still audited.
   */
  async adminDeleteBusiness(id: BusinessId, ctx: AdminContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // FOR UPDATE: the offboarding erase holds this row lock (CH-4c: the
      // read used to sit outside the transaction).
      await tx.$queryRaw`SELECT "id" FROM "businesses" WHERE "id" = ${id} FOR UPDATE`;
      const business = await tx.business.findUnique({
        where: { id },
        select: { status: true },
      });
      if (!business) throw new NotFoundException('Business not found');
      if (!keepsDeletedRow('deleted', business)) {
        await tx.business.update({
          where: { id },
          data: {
            status: 'deleted',
            ...closingFor('deleted', business, ctx.adminId),
          },
        });
      }
      await tx.auditLog.create({
        data: tenantAuditRow(ctx, id, 'admin.delete_business', {
          previousStatus: business.status,
        }),
      });
      await adminAudit(tx, ctx, {
        action: 'admin.business.delete',
        targetType: 'business',
        targetId: id,
        businessId: id,
        before: { status: business.status },
        after: { status: 'deleted' },
      });
    });
    await invalidateBusinessAccess(this.deps.cacheManager, this.prisma, id);

    this.deps.logger.log(`Admin ${ctx.adminId} deleted business ${id}`);
  }

  /** One business's suspend/activate: its own transaction and audit rows. */
  private async bulkSetStatus(
    businessId: BusinessId,
    dto: BulkBusinessActionDto,
    status: string,
    ctx: AdminContext,
  ) {
    await this.prisma.$transaction(async (tx) => {
      // CH-4c: the same closing rules as one business's status change. The
      // bulk path restored an offboarded business and left a stale closing
      // period on one it brought back.
      await tx.$queryRaw`SELECT "id" FROM "businesses" WHERE "id" = ${businessId} FOR UPDATE`;
      const previous = await tx.business.findUnique({
        where: { id: businessId },
        select: { status: true, piiErasedAt: true },
      });
      if (!previous) throw new NotFoundException('Business not found');
      assertRestorable(previous, status);
      await tx.business.update({
        where: { id: businessId },
        data: { status, ...closingFor(status, previous, ctx.adminId) },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: ctx.adminId,
          action: `admin.bulk_${dto.action}_business`,
          resource: 'business',
          resourceId: businessId,
          details: { newStatus: status } as object,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
        },
      });
      await adminAudit(tx, ctx, {
        action: `admin.business.bulk_${dto.action}`,
        targetType: 'business',
        targetId: businessId,
        businessId,
        before: { status: previous.status },
        after: { status },
      });
    });
  }

  /**
   * Suspend or activate many businesses (BE-PA-02). One transaction **per
   * business**, each with its tenant and platform audit rows: the old single
   * interactive transaction aborted on the first failing statement, and the
   * per-item try/catch couldn't recover it. Failures are listed.
   */
  async bulkBusinessAction(
    dto: BulkBusinessActionDto,
    ctx: AdminContext,
  ): Promise<{
    processed: number;
    failed: number;
    failures: Array<{ id: string; reason: string }>;
  }> {
    let processed = 0;
    const failures: Array<{ id: string; reason: string }> = [];

    const status =
      dto.action === BulkBusinessAction.SUSPEND ? 'suspended' : 'active';

    for (const businessId of dto.ids) {
      try {
        await this.bulkSetStatus(businessId, dto, status, ctx);
        processed++;
        await invalidateBusinessAccess(
          this.deps.cacheManager,
          this.prisma,
          businessId,
        );
      } catch (error) {
        failures.push({
          id: businessId,
          reason: error instanceof Error ? error.message : String(error),
        });
        this.deps.logger.warn(
          `Bulk business action failed for business ${businessId}: ${error}`,
        );
      }
    }

    this.deps.logger.log(
      `Admin ${ctx.adminId} performed bulk ${dto.action} on ${processed} businesses (${failures.length} failed) [ip=${ctx.ipAddress}]`,
    );

    return { processed, failed: failures.length, failures };
  }
}
