import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { withoutSecrets } from 'src/lib/common/utils/business-settings.util';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { AuthConfig } from 'src/lib/auth/auth.config';
import {
  LIVE_STATUSES,
  openBillingField,
  mrrOfRow,
  writePlatformAudit,
  type PlatformAuditEntry,
  type PlatformAuditTx,
} from 'src/lib/billing';
import {
  BillingWebhookService,
  SubscriptionService,
} from 'src/modules/subscription';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { invalidateBusinessAccess, invalidateUserAccess } from 'src/lib/common';
import {
  MoneyByCurrency,
  mergeMoney,
  moneyByCurrency,
} from 'src/lib/common/utils';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import { CreatePlanDto } from './dto/create-plan.dto';
import { UpdatePlanDto } from './dto/update-plan.dto';
import { BulkUserActionDto, BulkUserAction } from './dto/bulk-user-action.dto';
import {
  BulkBusinessActionDto,
  BulkBusinessAction,
} from './dto/bulk-business-action.dto';
import type {
  AdminUpdateBusinessDto,
  AdminUpdateUserProfileDto,
} from './dto/admin-update.dto';

const BUSINESS_SORT_ALLOWLIST = [
  'name',
  'createdAt',
  'status',
  'type',
  'updatedAt',
];
const USER_SORT_ALLOWLIST = ['name', 'email', 'createdAt', 'role', 'updatedAt'];
const WEBHOOK_SORT_ALLOWLIST = ['createdAt', 'provider', 'eventType', 'status'];
const MAX_PAGE_LIMIT = 100;

export interface LiveStats {
  // Money spanning tenants is per-currency. See `MoneyByCurrency` -- these
  // figures aggregate every outlet on the platform, and outlets bill in
  // different currencies, so a scalar here is not a meaningful amount.
  ordersToday: { count: number; revenue: MoneyByCurrency };
  paymentsToday: { count: number; amount: MoneyByCurrency };
  activeBusinesses: number;
  newUsersToday: number;
  webhookHealth: { processed: number; failed: number; pending: number };
  recentErrors: { message: string; timestamp: string; source: string }[];
  ordersPerHour: { hour: string; count: number }[];
  revenuePerHour: { hour: string; amount: MoneyByCurrency }[];
}

export interface PlatformStats {
  totalBusinesses: number;
  activeBusinesses: number;
  totalUsers: number;
  totalOrders: number;
  totalRevenue: MoneyByCurrency;
  businessesByType: Record<string, number>;
  businessesByStatus: Record<string, number>;
  recentBusinesses: Array<{
    id: string;
    name: string;
    type: string;
    status: string;
    createdAt: Date;
  }>;
  recentUsers: Array<{
    id: string;
    name: string | null;
    email: string;
    createdAt: Date;
  }>;
  subscriptionStats: {
    total: number;
    active: number;
    canceled: number;
    byPlan: Record<string, number>;
  };
  growthMetrics: {
    businessesThisMonth: number;
    usersThisMonth: number;
    ordersThisMonth: number;
    revenueThisMonth: MoneyByCurrency;
  };
}

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface BusinessListFilters {
  status?: string;
  type?: string;
  search?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface UserListFilters {
  banned?: boolean;
  search?: string;
  role?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface SubscriptionListFilters {
  status?: string;
  planId?: string;
  source?: string;
  search?: string;
}

/** Who did an admin action, from where (platform audit, BE-PA-01). */
export interface AdminContext {
  adminId: string;
  ipAddress?: string;
  userAgent?: string;
}

/** GSTIN masked for admin screens: first 2 and last 1 kept. */
export function maskGstin(gstin: string | null | undefined): string | null {
  if (!gstin) return null;
  if (gstin.length <= 3) return '•'.repeat(gstin.length);
  return gstin.slice(0, 2) + '•'.repeat(gstin.length - 3) + gstin.slice(-1);
}

export interface WebhookEventFilters {
  provider?: string;
  status?: string;
  eventType?: string;
  startDate?: Date;
  endDate?: Date;
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    private readonly betterAuth: BetterAuthService<AuthConfig>,
    private readonly subscriptionService: SubscriptionService,
    private readonly billingWebhooks: BillingWebhookService,
  ) {}

  /** An admin read of tenant data: one row per page view (§8). */
  private auditRead(ctx: AdminContext, thing: string, businessId: string) {
    return this.audit(this.prisma, ctx, {
      action: `admin.read.${thing}`,
      targetType: 'business',
      targetId: businessId,
      restaurantId: businessId,
    });
  }

  /**
   * One platform audit row (BE-PA-01). Pass the transaction so the row
   * commits with the action; `before`/`after` hold no PII.
   */
  private audit(
    tx: PlatformAuditTx,
    ctx: AdminContext,
    entry: Omit<PlatformAuditEntry, 'actorUserId' | 'ip' | 'userAgent'>,
  ): Promise<void> {
    return writePlatformAudit(tx, {
      ...entry,
      actorUserId: ctx.adminId,
      ip: ctx.ipAddress ?? null,
      userAgent: ctx.userAgent ?? null,
    });
  }

  async getPlatformStats(): Promise<PlatformStats> {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    // Parallel queries for better performance
    const [
      totalBusinesses,
      activeBusinesses,
      totalUsers,
      totalOrders,
      businessesByType,
      businessesByStatus,
      recentBusinesses,
      recentUsers,
      totalSubscriptions,
      activeSubscriptions,
      canceledSubscriptions,
      subscriptionsByPlan,
      businessesThisMonth,
      usersThisMonth,
      ordersThisMonth,
      paymentsAggregate,
      paymentsThisMonth,
    ] = await Promise.all([
      // Total businesses
      this.prisma.restaurant.count(),
      // Active businesses
      this.prisma.restaurant.count({ where: { status: 'active' } }),
      // Total users
      this.prisma.user.count(),
      // Total orders
      this.prisma.order.count(),
      // Businesses by type
      this.prisma.restaurant.groupBy({
        by: ['type'],
        _count: { id: true },
      }),
      // Businesses by status
      this.prisma.restaurant.groupBy({
        by: ['status'],
        _count: { id: true },
      }),
      // Recent businesses
      this.prisma.restaurant.findMany({
        select: {
          id: true,
          name: true,
          type: true,
          status: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      // Recent users
      this.prisma.user.findMany({
        select: { id: true, name: true, email: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      // Total subscriptions
      this.prisma.subscription.count(),
      // Active subscriptions
      this.prisma.subscription.count({ where: { status: 'active' } }),
      // Canceled subscriptions
      this.prisma.subscription.count({ where: { status: 'canceled' } }),
      // Subscriptions by plan
      this.prisma.subscription.groupBy({
        by: ['planId'],
        _count: { _all: true },
      }),
      // Businesses this month
      this.prisma.restaurant.count({
        where: { createdAt: { gte: startOfMonth } },
      }),
      // Users this month
      this.prisma.user.count({
        where: { createdAt: { gte: startOfMonth } },
      }),
      // Orders this month
      this.prisma.order.count({
        where: { createdAt: { gte: startOfMonth } },
      }),
      // Total revenue from completed payments, split by currency. A plain
      // `aggregate` here summed every tenant's payments regardless of currency
      // and the dashboard rendered the result as USD.
      this.prisma.payment.groupBy({
        by: ['currency'],
        where: { status: 'completed' },
        _sum: { amount: true },
      }),
      // Revenue this month, likewise per currency
      this.prisma.payment.groupBy({
        by: ['currency'],
        where: {
          status: 'completed',
          createdAt: { gte: startOfMonth },
        },
        _sum: { amount: true },
      }),
    ]);

    // Process businesses by type
    const typeStats: Record<string, number> = {};
    for (const item of businessesByType) {
      typeStats[item.type] = item._count.id;
    }

    // Process businesses by status
    const statusStats: Record<string, number> = {};
    for (const item of businessesByStatus) {
      statusStats[item.status] = item._count.id;
    }

    // Process subscription stats
    const byPlan: Record<string, number> = {};
    if (subscriptionsByPlan.length > 0) {
      const planIds = subscriptionsByPlan.map((s) => s.planId);
      const plans = await this.prisma.subscriptionPlan.findMany({
        where: { id: { in: planIds } },
        select: { id: true, name: true },
      });
      const planNameMap = new Map(plans.map((p) => [p.id, p.name]));
      for (const group of subscriptionsByPlan) {
        const planName = planNameMap.get(group.planId) || String(group.planId);
        byPlan[planName] = group._count._all;
      }
    }
    const subscriptionStats = {
      total: totalSubscriptions,
      active: activeSubscriptions,
      canceled: canceledSubscriptions,
      byPlan,
    };

    return {
      totalBusinesses,
      activeBusinesses,
      totalUsers,
      totalOrders,
      totalRevenue: moneyByCurrency(
        paymentsAggregate.map((r) => ({
          currency: r.currency,
          amount: r._sum.amount,
        })),
      ),
      businessesByType: typeStats,
      businessesByStatus: statusStats,
      recentBusinesses,
      recentUsers,
      subscriptionStats,
      growthMetrics: {
        businessesThisMonth,
        usersThisMonth,
        ordersThisMonth,
        revenueThisMonth: moneyByCurrency(
          paymentsThisMonth.map((r) => ({
            currency: r.currency,
            amount: r._sum.amount,
          })),
        ),
      },
    };
  }

  async getLiveStats(): Promise<LiveStats> {
    const now = new Date();
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);

    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    // Helper function to convert BigInt values to numbers
    const convertBigIntToNumber = (data: any[]): any[] => {
      return data.map((row) => {
        const converted: Record<string, any> = {};
        for (const [key, value] of Object.entries(row)) {
          converted[key] = typeof value === 'bigint' ? Number(value) : value;
        }
        return converted;
      });
    };

    const [
      ordersTodayStats,
      paymentsTodayCount,
      paymentsTodayAmount,
      activeBusinesses,
      newUsersToday,
      webhookGroupBy,
      recentFailedWebhooks,
      ordersPerHourRaw,
    ] = await Promise.all([
      // Orders today count + revenue via raw SQL (avoids loading all order rows)
      this.prisma.$queryRaw<
        Array<{
          currency: string;
          order_count: bigint;
          total_revenue: Prisma.Decimal;
        }>
      >`
        SELECT
          currency,
          COUNT(*) as order_count,
          COALESCE(SUM((pricing->>'total')::numeric), 0) as total_revenue
        FROM orders
        WHERE created_at >= ${todayStart}
        GROUP BY currency
      `,
      // Payments today count
      this.prisma.payment.count({
        where: { createdAt: { gte: todayStart } },
      }),
      // Payments today amount, per currency
      this.prisma.payment.groupBy({
        by: ['currency'],
        where: { createdAt: { gte: todayStart }, status: 'completed' },
        _sum: { amount: true },
      }),
      // Active businesses (businesses with orders today)
      this.prisma.order.groupBy({
        by: ['restaurantId'],
        where: { createdAt: { gte: todayStart } },
      }),
      // New users today
      this.prisma.user.count({
        where: { createdAt: { gte: todayStart } },
      }),
      // Webhook health
      this.prisma.webhookEvent.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      // Recent failed webhook events (last 5)
      this.prisma.webhookEvent.findMany({
        where: { status: 'failed' },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          errorMessage: true,
          createdAt: true,
          provider: true,
          eventType: true,
        },
      }),
      // Orders per hour (last 24 hours) - raw SQL for hourly grouping
      this.prisma.$queryRaw`
        SELECT
          to_char(created_at, 'HH24:00') as hour,
          currency,
          COUNT(*) as count,
          COALESCE(SUM(CAST((pricing->>'total') AS DECIMAL)), 0) as revenue
        FROM orders
        WHERE created_at >= ${last24h}
        GROUP BY to_char(created_at, 'HH24:00'), currency
        ORDER BY hour ASC
      `,
    ]);

    // Extract count and revenue from aggregated raw SQL result
    // One row per currency now; the count folds across them, the revenue does
    // not.
    const ordersTodayCount = ordersTodayStats.reduce(
      (sum, row) => sum + Number(row.order_count ?? 0),
      0,
    );
    const todayRevenue = moneyByCurrency(
      ordersTodayStats.map((row) => ({
        currency: row.currency,
        amount: row.total_revenue,
      })),
    );

    // Process webhook health
    const webhookHealth = { processed: 0, failed: 0, pending: 0 };
    for (const group of webhookGroupBy) {
      if (group.status === 'processed') {
        webhookHealth.processed = group._count._all;
      } else if (group.status === 'failed') {
        webhookHealth.failed = group._count._all;
      } else if (group.status === 'pending') {
        webhookHealth.pending = group._count._all;
      }
    }

    // Process recent errors
    const recentErrors = recentFailedWebhooks.map((webhook) => ({
      message: webhook.errorMessage || 'Unknown error',
      timestamp: webhook.createdAt.toISOString(),
      source: `${webhook.provider}/${webhook.eventType}`,
    }));

    // Process orders per hour data
    // Rows are now (hour x currency), so an hour can appear several times.
    // Order counts fold across currencies; revenue stays split.
    const ordersPerHourData = convertBigIntToNumber(ordersPerHourRaw as any[]);
    const perHour = new Map<
      string,
      { count: number; revenue: Array<{ currency: string; amount: unknown }> }
    >();
    for (const row of ordersPerHourData) {
      const hour = String(row.hour);
      const entry = perHour.get(hour) ?? { count: 0, revenue: [] };
      entry.count += Number(row.count ?? 0);
      entry.revenue.push({
        currency: String(row.currency),
        amount: row.revenue,
      });
      perHour.set(hour, entry);
    }

    const hours = [...perHour.keys()].sort();
    const ordersPerHour = hours.map((hour) => ({
      hour,
      count: perHour.get(hour)!.count,
    }));
    const revenuePerHour = hours.map((hour) => ({
      hour,
      amount: moneyByCurrency(perHour.get(hour)!.revenue),
    }));

    return {
      ordersToday: { count: ordersTodayCount, revenue: todayRevenue },
      paymentsToday: {
        count: paymentsTodayCount,
        amount: moneyByCurrency(
          paymentsTodayAmount.map((r) => ({
            currency: r.currency,
            amount: r._sum.amount,
          })),
        ),
      },
      activeBusinesses: activeBusinesses.length,
      newUsersToday,
      webhookHealth,
      recentErrors,
      ordersPerHour,
      revenuePerHour,
    };
  }

  async listAllBusinesses(
    page: number = 1,
    limit: number = 20,
    filters: BusinessListFilters = {},
  ): Promise<PaginatedResult<any>> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where: Prisma.RestaurantWhereInput = {};

    if (filters.status) {
      where.status = filters.status;
    }

    if (filters.type) {
      where.type = filters.type;
    }

    if (filters.search) {
      where.OR = [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { slug: { contains: filters.search, mode: 'insensitive' } },
      ];
    }

    const orderBy: Prisma.RestaurantOrderByWithRelationInput = {};
    if (filters.sortBy) {
      if (!BUSINESS_SORT_ALLOWLIST.includes(filters.sortBy)) {
        throw new BadRequestException(
          `Invalid sortBy field: ${filters.sortBy}. Allowed: ${BUSINESS_SORT_ALLOWLIST.join(', ')}`,
        );
      }
      orderBy[
        filters.sortBy as keyof Prisma.RestaurantOrderByWithRelationInput
      ] = filters.sortOrder || 'desc';
    } else {
      orderBy.createdAt = 'desc';
    }

    const [data, total] = await Promise.all([
      this.prisma.restaurant.findMany({
        where,
        skip,
        take: safeLimit,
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
      this.prisma.restaurant.count({ where }),
    ]);

    return {
      // Platform staff don't need the tenants' gateway secrets either.
      data: data.map(withoutSecrets),
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  /**
   * Business detail for the console. A read of tenant data: one
   * `admin.read.business` platform audit row per call (§8).
   */
  async getBusinessDetails(id: string, ctx: AdminContext): Promise<any> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id },
      include: {
        businessUsers: {
          include: {
            user: {
              select: { id: true, name: true, email: true },
            },
          },
        },
        owner: {
          select: {
            id: true,
            name: true,
            email: true,
            createdAt: true,
          },
        },
        // This business's own subscription rows (per-business billing).
        subscriptions: {
          include: { plan: true },
          orderBy: { createdAt: 'desc' as const },
          take: 5,
        },
        _count: {
          select: {
            orders: true,
            payments: true,
            tables: true,
            menuItems: true,
            inventoryItems: true,
            expenses: true,
            businessUsers: true,
          },
        },
      },
    });

    if (!business) {
      return null;
    }

    // Get recent orders and revenue
    const [recentOrders, totalRevenue] = await Promise.all([
      this.prisma.order.findMany({
        where: { restaurantId: id },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          orderNumber: true,
          status: true,
          paymentStatus: true,
          pricing: true,
          createdAt: true,
        },
      }),
      this.prisma.payment.aggregate({
        where: { restaurantId: id, status: 'completed' },
        _sum: { amount: true },
      }),
    ]);

    await this.audit(this.prisma, ctx, {
      action: 'admin.read.business',
      targetType: 'business',
      targetId: id,
      restaurantId: id,
    });

    return {
      ...withoutSecrets(business),
      subscriptions: business.subscriptions,
      recentOrders,
      totalRevenue: Number(totalRevenue._sum.amount || 0),
    };
  }

  async updateBusinessStatus(
    id: string,
    status: string,
    ctx: AdminContext,
  ): Promise<any> {
    const business = await this.prisma.$transaction(async (tx) => {
      const previous = await tx.restaurant.findUnique({
        where: { id },
        select: { status: true },
      });
      if (!previous) throw new NotFoundException('Business not found');
      const business = await tx.restaurant.update({
        where: { id },
        data: { status },
      });

      await tx.auditLog.create({
        data: {
          userId: ctx.adminId,
          action: 'business.status_update',
          resource: 'business',
          resourceId: id,
          restaurantId: id,
          details: { status, previousStatus: previous.status },
          ipAddress: ctx.ipAddress || null,
          userAgent: ctx.userAgent || null,
        },
      });
      await this.audit(tx, ctx, {
        action: 'admin.business.status_update',
        targetType: 'business',
        targetId: id,
        restaurantId: id,
        before: { status: previous.status },
        after: { status },
      });

      return withoutSecrets(business);
    });

    // BusinessAccessGuard reads status from the cached features entry; without
    // this a suspension (or restore) waited out the 5-minute TTL (IDT-03).
    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);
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
    id: string,
    dto: AdminUpdateBusinessDto,
    ctx: AdminContext,
  ): Promise<any> {
    const business = await this.prisma.$transaction(async (tx) => {
      const current = await tx.restaurant.findUnique({
        where: { id },
        select: { address: true, contact: true },
      });
      if (!current) throw new NotFoundException('Business not found');
      const asObject = (v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? (v as Record<string, unknown>)
          : {};
      const data: Prisma.RestaurantUpdateInput = {};
      if (dto.name !== undefined) data.name = dto.name;
      if (dto.description !== undefined) data.description = dto.description;
      if (dto.address !== undefined) {
        data.address = {
          ...asObject(current.address),
          ...dto.address,
        } as Prisma.InputJsonValue;
      }
      if (dto.contact !== undefined) {
        data.contact = {
          ...asObject(current.contact),
          ...dto.contact,
        } as Prisma.InputJsonValue;
      }
      const fields = Object.keys(data);
      if (fields.length === 0) {
        throw new BadRequestException('No fields to update');
      }
      const updated = await tx.restaurant.update({ where: { id }, data });
      await tx.auditLog.create({
        data: {
          restaurantId: id,
          userId: ctx.adminId,
          action: 'admin.update_business',
          resource: 'business',
          resourceId: id,
          details: { updatedFields: fields },
          ipAddress: ctx.ipAddress || null,
          userAgent: ctx.userAgent || null,
        },
      });
      await this.audit(tx, ctx, {
        action: 'admin.business.update',
        targetType: 'business',
        targetId: id,
        restaurantId: id,
        after: { updatedFields: fields },
      });
      return updated;
    });

    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);
    this.logger.log(`Admin ${ctx.adminId} updated business ${id}`);
    return withoutSecrets(business);
  }

  async adminDeleteBusiness(id: string, ctx: AdminContext): Promise<void> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id },
      select: { status: true },
    });

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.restaurant.update({
        where: { id },
        data: { status: 'deleted' },
      });
      await tx.auditLog.create({
        data: {
          restaurantId: id,
          userId: ctx.adminId,
          action: 'admin.delete_business',
          resource: 'business',
          resourceId: id,
          details: { previousStatus: business.status },
          ipAddress: ctx.ipAddress || null,
          userAgent: ctx.userAgent || null,
        },
      });
      await this.audit(tx, ctx, {
        action: 'admin.business.delete',
        targetType: 'business',
        targetId: id,
        restaurantId: id,
        before: { status: business.status },
        after: { status: 'deleted' },
      });
    });
    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);

    this.logger.log(`Admin ${ctx.adminId} deleted business ${id}`);
  }

  async listAllUsers(
    page: number = 1,
    limit: number = 20,
    filters: UserListFilters = {},
  ): Promise<PaginatedResult<any>> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where: Prisma.UserWhereInput = {};

    if (filters.banned !== undefined) {
      where.banned = filters.banned;
    }

    if (filters.search) {
      where.OR = [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { email: { contains: filters.search, mode: 'insensitive' } },
      ];
    }

    if (filters.role) {
      where.role = filters.role;
    }

    const orderBy: Prisma.UserOrderByWithRelationInput = {};
    if (filters.sortBy) {
      if (!USER_SORT_ALLOWLIST.includes(filters.sortBy)) {
        throw new BadRequestException(
          `Invalid sortBy field: ${filters.sortBy}. Allowed: ${USER_SORT_ALLOWLIST.join(', ')}`,
        );
      }
      orderBy[filters.sortBy as keyof Prisma.UserOrderByWithRelationInput] =
        filters.sortOrder || 'desc';
    } else {
      orderBy.createdAt = 'desc';
    }

    const [data, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip,
        take: safeLimit,
        orderBy,
        select: {
          id: true,
          name: true,
          email: true,
          emailVerified: true,
          image: true,
          role: true,
          banned: true,
          createdAt: true,
          updatedAt: true,
          _count: {
            select: {
              businessUsers: true,
              ownedRestaurants: true,
              orders: true,
            },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  async getUserDetails(id: string): Promise<any> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        accounts: {
          select: { providerId: true, createdAt: true },
        },
        businessUsers: {
          include: {
            restaurant: {
              select: {
                id: true,
                name: true,
                slug: true,
                type: true,
                status: true,
              },
            },
          },
        },
        ownedRestaurants: {
          select: {
            id: true,
            name: true,
            slug: true,
            type: true,
            status: true,
            createdAt: true,
          },
        },
        subscriptions: {
          include: {
            plan: true,
          },
        },
        sessions: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { createdAt: true },
        },
        _count: {
          select: {
            orders: true,
            sessions: true,
            businessUsers: true,
            ownedRestaurants: true,
          },
        },
      },
    });

    if (!user) return null;

    // Derive extra info
    const authMethods = user.accounts.map((a) => a.providerId);
    const lastLogin = user.sessions[0]?.createdAt || null;

    return {
      ...user,
      accounts: undefined,
      sessions: undefined,
      authMethods,
      lastLogin,
    };
  }

  /**
   * Admin edit of a user's name or email (BE-PA-22). A new email resets
   * verification, must be free (`EMAIL_TAKEN`), and revokes the user's
   * sessions so the old address can't keep acting. Returns only the edited
   * fields, never the full user row.
   */
  async updateUserProfile(
    userId: string,
    dto: AdminUpdateUserProfileDto,
    ctx: AdminContext,
  ): Promise<{
    id: string;
    name: string | null;
    email: string;
    emailVerified: boolean;
  }> {
    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });
    if (!existing) throw new NotFoundException('User not found');

    const data: Prisma.UserUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    const email = dto.email?.trim().toLowerCase();
    const emailChanged = !!email && email !== existing.email.toLowerCase();
    if (emailChanged) {
      const taken = await this.prisma.user.findFirst({
        where: {
          email: { equals: email, mode: 'insensitive' },
          id: { not: userId },
        },
        select: { id: true },
      });
      if (taken) {
        throw new ConflictException({
          code: 'EMAIL_TAKEN',
          message: 'Another account already uses that email.',
        });
      }
      data.email = email;
      data.emailVerified = false;
    }
    const fields = Object.keys(data).filter((k) => k !== 'emailVerified');
    if (fields.length === 0) {
      throw new BadRequestException('No fields to update');
    }

    const { user, revoked } = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: userId },
        data,
        select: { id: true, name: true, email: true, emailVerified: true },
      });
      const revoked = emailChanged
        ? (await tx.session.deleteMany({ where: { userId } })).count
        : 0;
      await this.audit(tx, ctx, {
        action: 'admin.user.update_profile',
        targetType: 'user',
        targetId: userId,
        after: {
          updatedFields: fields,
          emailVerificationReset: emailChanged,
          sessionsRevoked: revoked,
        },
      });
      return { user, revoked };
    });
    if (revoked > 0) {
      await invalidateUserAccess(this.cacheManager, this.prisma, userId);
    }

    this.logger.log(
      `Admin ${ctx.adminId} updated profile for user ${userId}: ${fields.join(', ')}`,
    );
    return user;
  }

  /**
   * Platform role: exactly `user` or `super_admin` (BE-PA-03, BE-37). An
   * admin can't change their own role (`ROLE_CHANGE_SELF`) or demote the last
   * super admin (`LAST_SUPER_ADMIN`); the target's sessions are revoked in
   * the same transaction so the new role applies at once.
   * Step-up 2FA for granting super_admin is phase B (§8).
   */
  async updateUserGlobalRole(
    userId: string,
    role: 'user' | 'super_admin',
    ctx: AdminContext,
  ): Promise<{ id: string; role: string | null }> {
    if (userId === ctx.adminId) {
      throw new BadRequestException({
        code: 'ROLE_CHANGE_SELF',
        message: "You can't change your own platform role.",
      });
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const previous = await tx.user.findUnique({
        where: { id: userId },
        select: { role: true },
      });
      if (!previous) throw new NotFoundException('User not found');
      if (previous.role === 'super_admin' && role !== 'super_admin') {
        const admins = await tx.user.count({ where: { role: 'super_admin' } });
        if (admins <= 1) {
          throw new ConflictException({
            code: 'LAST_SUPER_ADMIN',
            message: "The last super admin can't be demoted.",
          });
        }
      }
      const user = await tx.user.update({
        where: { id: userId },
        data: { role },
        select: { id: true, role: true },
      });
      const sessions = await tx.session.deleteMany({ where: { userId } });
      await this.audit(tx, ctx, {
        action: 'admin.user.update_role',
        targetType: 'user',
        targetId: userId,
        before: { role: previous.role ?? null },
        after: { role, sessionsRevoked: sessions.count },
      });
      return { user, previousRole: previous.role };
    });

    await invalidateUserAccess(this.cacheManager, this.prisma, userId);
    this.logger.log(
      `Admin ${ctx.adminId} updated user ${userId} role: ${result.previousRole} → ${role} [ip=${ctx.ipAddress}]`,
    );

    return result.user;
  }

  async getAuditLogs(
    page: number = 1,
    limit: number = 50,
    filters: {
      userId?: string;
      resource?: string;
      action?: string;
      startDate?: Date;
      endDate?: Date;
    } = {},
  ): Promise<PaginatedResult<any>> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where: Prisma.AuditLogWhereInput = {};

    if (filters.userId) {
      where.userId = filters.userId;
    }

    if (filters.resource) {
      where.resource = filters.resource;
    }

    if (filters.action) {
      where.action = filters.action;
    }

    if (filters.startDate || filters.endDate) {
      where.createdAt = {};
      if (filters.startDate) {
        (where.createdAt as any).gte = filters.startDate;
      }
      if (filters.endDate) {
        (where.createdAt as any).lte = filters.endDate;
      }
    }

    const [data, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        skip,
        take: safeLimit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: { id: true, name: true, email: true },
          },
          restaurant: {
            select: { id: true, name: true, slug: true },
          },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  async getPlatformAnalytics(startDate?: Date, endDate?: Date): Promise<any> {
    // Validate dates
    if (startDate && isNaN(startDate.getTime())) {
      throw new BadRequestException('Invalid startDate');
    }
    if (endDate && isNaN(endDate.getTime())) {
      throw new BadRequestException('Invalid endDate');
    }
    if (startDate && endDate && startDate > endDate) {
      throw new BadRequestException('startDate must be before endDate');
    }

    const now = new Date();
    const start =
      startDate || new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const end = endDate || now;

    // Helper function to convert BigInt values to numbers
    const convertBigIntToNumber = (data: any[]): any[] => {
      return data.map((row) => {
        const converted: Record<string, any> = {};
        for (const [key, value] of Object.entries(row)) {
          converted[key] = typeof value === 'bigint' ? Number(value) : value;
        }
        return converted;
      });
    };

    // Daily stats are grouped by (date, currency): one row per day per
    // currency. A single revenue column here summed every tenant's orders
    // regardless of what they bill in.
    const dailyStatsRaw = await this.prisma.$queryRaw`
      SELECT
        DATE(created_at) as date,
        currency,
        COUNT(*) as orders_count,
        COALESCE(SUM(CAST((pricing->>'total') AS DECIMAL)), 0) as revenue
      FROM orders
      WHERE created_at >= ${start} AND created_at <= ${end}
      GROUP BY DATE(created_at), currency
      ORDER BY date ASC
    `;

    // Get user growth
    const userGrowthRaw = await this.prisma.$queryRaw`
      SELECT
        DATE(created_at) as date,
        COUNT(*) as new_users
      FROM users
      WHERE created_at >= ${start} AND created_at <= ${end}
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `;

    // Get business growth
    const businessGrowthRaw = await this.prisma.$queryRaw`
      SELECT
        DATE(created_at) as date,
        COUNT(*) as new_businesses
      FROM restaurants
      WHERE created_at >= ${start} AND created_at <= ${end}
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `;

    // Get top performing businesses
    const topBusinessesRaw = await this.prisma.$queryRaw`
      SELECT
        r.id,
        r.name,
        r.type,
        r.currency,
        COUNT(o.id) as order_count,
        COALESCE(SUM(CAST((o.pricing->>'total') AS DECIMAL)), 0) as total_revenue
      FROM restaurants r
      LEFT JOIN orders o ON r.id = o.restaurant_id
      WHERE o.created_at >= ${start} AND o.created_at <= ${end}
      GROUP BY r.id, r.name, r.type, r.currency
      ORDER BY total_revenue DESC
      LIMIT 10
    `;

    return {
      period: { start, end },
      dailyStats: convertBigIntToNumber(dailyStatsRaw as any[]),
      userGrowth: convertBigIntToNumber(userGrowthRaw as any[]),
      businessGrowth: convertBigIntToNumber(businessGrowthRaw as any[]),
      topBusinesses: convertBigIntToNumber(topBusinessesRaw as any[]),
    };
  }

  // ==================== SUBSCRIPTIONS (pa06/pa07, read-only) ====================

  static readonly SUBSCRIPTION_ROW_INCLUDE = {
    restaurant: { select: { id: true, name: true, type: true } },
    billingUser: { select: { id: true, email: true } },
    plan: { select: { id: true, slug: true, displayName: true } },
  } as const;

  static toSubscriptionRow(
    sub: Prisma.SubscriptionGetPayload<{
      include: typeof AdminService.SUBSCRIPTION_ROW_INCLUDE;
    }>,
  ) {
    return {
      id: sub.id,
      businessId: sub.restaurantId,
      businessName: sub.restaurant?.name ?? null,
      businessType: sub.restaurant?.type ?? null,
      payerId: sub.billingUserId,
      payerEmailMasked: sub.billingUser?.email
        ? maskEmail(sub.billingUser.email)
        : null,
      plan: {
        id: sub.plan.id,
        slug: sub.plan.slug,
        displayName: sub.plan.displayName,
      },
      status: sub.status,
      source: sub.source,
      mrrPaise: mrrOfRow(sub),
      currency: sub.currency,
      currentPeriodEnd: sub.currentPeriodEnd,
      trialEnd: sub.trialEnd,
      compUntil: sub.compUntil,
      pastDueEndsAt: sub.pastDueEndsAt,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      dodoSubscriptionId: sub.dodoSubscriptionId,
      needsBusiness: sub.restaurantId === null,
      createdAt: sub.createdAt,
    };
  }

  /**
   * One row per business subscription (pa06). Live rows by default; a
   * `status` filter shows history. Payer emails are masked. Admin billing
   * actions are phase B (BE-PA-10): nothing here writes.
   */
  async getAllSubscriptions(
    page: number = 1,
    limit: number = 20,
    filters: SubscriptionListFilters = {},
  ): Promise<
    PaginatedResult<ReturnType<typeof AdminService.toSubscriptionRow>>
  > {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where: Prisma.SubscriptionWhereInput = {
      status: filters.status ? filters.status : { in: [...LIVE_STATUSES] },
      ...(filters.planId ? { planId: filters.planId } : {}),
      ...(filters.source ? { source: filters.source } : {}),
      ...(filters.search
        ? {
            OR: [
              {
                restaurant: {
                  name: { contains: filters.search, mode: 'insensitive' },
                },
              },
              {
                billingUser: {
                  email: { contains: filters.search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.subscription.findMany({
        where,
        skip,
        take: safeLimit,
        orderBy: { createdAt: 'desc' },
        include: AdminService.SUBSCRIPTION_ROW_INCLUDE,
      }),
      this.prisma.subscription.count({ where }),
    ]);

    return {
      data: rows.map((r) => AdminService.toSubscriptionRow(r)),
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  /**
   * pa07: one subscription with its billing details (GSTIN masked) and a
   * newest-first timeline of MRR changes, webhook events (never payloads),
   * payments and admin actions. Audited as `admin.read.subscription`.
   */
  async getSubscriptionDetail(id: string, ctx: AdminContext) {
    const sub = await this.prisma.subscription.findUnique({
      where: { id },
      include: AdminService.SUBSCRIPTION_ROW_INCLUDE,
    });
    if (!sub) throw new NotFoundException('Subscription not found');

    const [mrr, webhooks, payments, audits] = await Promise.all([
      this.prisma.subscriptionMrrEvent.findMany({
        where: { subscriptionId: id },
        orderBy: { occurredAt: 'desc' },
        take: 100,
      }),
      sub.dodoSubscriptionId
        ? this.prisma.webhookEvent.findMany({
            where: { dodoSubscriptionId: sub.dodoSubscriptionId },
            orderBy: { createdAt: 'desc' },
            take: 100,
            select: {
              id: true,
              eventType: true,
              status: true,
              errorMessage: true,
              createdAt: true,
            },
          })
        : Promise.resolve([]),
      this.prisma.subscriptionPayment.findMany({
        where: { subscriptionId: id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          amountPaise: true,
          taxPaise: true,
          refundedPaise: true,
          status: true,
          paidAt: true,
          invoiceUrl: true,
          createdAt: true,
        },
      }),
      this.prisma.platformAuditLog.findMany({
        where: {
          // Admin reads are audited but aren't events in the timeline.
          NOT: { action: { startsWith: 'admin.read.' } },
          OR: [
            { targetType: 'subscription', targetId: id },
            ...(sub.restaurantId
              ? [
                  {
                    restaurantId: sub.restaurantId,
                    action: { startsWith: 'admin.' },
                    NOT: { action: { startsWith: 'admin.read.' } },
                  },
                ]
              : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          action: true,
          actorUserId: true,
          reason: true,
          createdAt: true,
        },
      }),
    ]);

    const timeline = [
      ...mrr.map((e) => ({
        at: e.occurredAt,
        kind: 'mrr' as const,
        id: e.id,
        label: e.kind,
        mrrBeforePaise: e.mrrBeforePaise,
        mrrAfterPaise: e.mrrAfterPaise,
      })),
      ...webhooks.map((w) => ({
        at: w.createdAt,
        kind: 'webhook' as const,
        id: w.id,
        label: w.eventType,
        status: w.status,
        error: w.errorMessage,
      })),
      ...payments.map((p) => ({
        at: p.paidAt ?? p.createdAt,
        kind: 'payment' as const,
        id: p.id,
        label: p.status,
        status: p.status,
        amountPaise: p.amountPaise,
        taxPaise: p.taxPaise,
        refundedPaise: p.refundedPaise,
        // The Dodo invoice shows the full GSTIN, name and address: admins
        // see that one exists, not the link (D19).
        hasInvoice: !!p.invoiceUrl,
      })),
      ...audits.map((a) => ({
        at: a.createdAt,
        kind: 'admin' as const,
        id: a.id,
        label: a.action,
        actorUserId: a.actorUserId,
        reason: a.reason,
      })),
    ]
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, 100);

    await this.audit(this.prisma, ctx, {
      action: 'admin.read.subscription',
      targetType: 'subscription',
      targetId: id,
      restaurantId: sub.restaurantId,
    });

    return {
      subscription: {
        ...AdminService.toSubscriptionRow(sub),
        billingDetails: {
          legalName: sub.billingLegalName ? 'on file' : null,
          gstinMasked: maskGstin(openBillingField(sub.taxId)),
          stateCode: sub.billingStateCode,
          pincode: sub.billingPincode,
        },
      },
      timeline,
    };
  }

  async getActivityFeed(limit: number = 20, since?: string): Promise<any[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);

    const where: Prisma.AuditLogWhereInput = {};

    if (since) {
      const sinceDate = new Date(since);
      if (!isNaN(sinceDate.getTime())) {
        where.createdAt = { gt: sinceDate };
      }
    }

    const logs = await this.prisma.auditLog.findMany({
      where,
      take: safeLimit,
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: { id: true, name: true, email: true, image: true },
        },
        restaurant: {
          select: { id: true, name: true },
        },
      },
    });

    return logs.map((log) => ({
      id: log.id,
      action: log.action,
      resource: log.resource,
      resourceId: log.resourceId,
      description: this.formatActivityDescription(log),
      userName: log.user?.name || log.user?.email || 'System',
      userEmail: log.user?.email || null,
      userImage: log.user?.image || null,
      businessName: log.restaurant?.name || null,
      timestamp: log.createdAt,
      details: log.details,
    }));
  }

  private formatActivityDescription(log: any): string {
    const userName = log.user?.name || log.user?.email || 'System';
    const businessName = log.restaurant?.name || '';

    const descriptions: Record<string, (d: any) => string> = {
      'business.create': (d) =>
        `${userName} created business "${d?.businessName || businessName}"`,
      'business.update': () => `${userName} updated business "${businessName}"`,
      'business.status_update': (d) =>
        `${userName} changed status of "${businessName}" to ${d?.newStatus || d?.status || 'unknown'}`,
      'order.create': (d) =>
        `${userName} created order ${d?.orderNumber || ''} at "${businessName}"`,
      'order.update': (d) =>
        `${userName} updated order ${d?.orderNumber || ''}`,
      'order.cancel': (d) =>
        `${userName} cancelled order ${d?.orderNumber || ''}`,
      'payment.create': () =>
        `${userName} processed payment at "${businessName}"`,
      'payment.refund': () => `${userName} issued refund at "${businessName}"`,
      'payment.split': () => `${userName} split payment at "${businessName}"`,
      'team.invite': () =>
        `${userName} invited team member to "${businessName}"`,
      'team.remove': () =>
        `${userName} removed team member from "${businessName}"`,
      'team.update_role': () =>
        `${userName} updated a team member's role at "${businessName}"`,
      'menu.create': () => `${userName} added menu item at "${businessName}"`,
      'menu.update': () => `${userName} updated menu at "${businessName}"`,
      'inventory.create': () =>
        `${userName} added inventory item at "${businessName}"`,
      'inventory.adjust': () =>
        `${userName} adjusted stock at "${businessName}"`,
      'expense.create': () => `${userName} logged expense at "${businessName}"`,
      'expense.approve': () =>
        `${userName} approved expense at "${businessName}"`,
      'table.create': () => `${userName} added table at "${businessName}"`,
      'subscription.cancel': () => `${userName} cancelled subscription`,
      'subscription.extend_trial': (d) =>
        `${userName} extended trial by ${d?.days || '?'} days`,
      'admin.ban_user': (d) => `Admin banned user ${d?.targetEmail || ''}`,
      'admin.unban_user': (d) => `Admin unbanned user ${d?.targetEmail || ''}`,
      'admin.update_role': (d) =>
        `Admin changed role for ${d?.targetEmail || ''} to ${d?.newRole || ''}`,
    };

    const formatter = descriptions[log.action];
    if (formatter) {
      try {
        return formatter(log.details);
      } catch {
        // fall through to default
      }
    }
    return `${userName} performed ${log.action} on ${log.resource}`;
  }

  async getWebhookEvents(
    page: number = 1,
    limit: number = 50,
    filters: WebhookEventFilters = {},
  ): Promise<PaginatedResult<any>> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where: Prisma.WebhookEventWhereInput = {};

    if (filters.provider) {
      where.provider = filters.provider;
    }

    if (filters.status) {
      where.status = filters.status;
    }

    if (filters.eventType) {
      where.eventType = { contains: filters.eventType, mode: 'insensitive' };
    }

    if (filters.startDate || filters.endDate) {
      where.createdAt = {};
      if (filters.startDate) {
        (where.createdAt as any).gte = filters.startDate;
      }
      if (filters.endDate) {
        (where.createdAt as any).lte = filters.endDate;
      }
    }

    const [data, total] = await Promise.all([
      this.prisma.webhookEvent.findMany({
        where,
        skip,
        take: safeLimit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          provider: true,
          eventType: true,
          eventId: true,
          status: true,
          retryCount: true,
          processedAt: true,
          errorMessage: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.webhookEvent.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  async getWebhookEventDetail(id: string): Promise<any> {
    const event = await this.prisma.webhookEvent.findUnique({
      where: { id },
    });

    if (!event) {
      return null;
    }

    return event;
  }

  /**
   * Retry a webhook event (pa14): re-runs the **handler** from the stored
   * payload through the same claim as a delivery (BE-PA-14), so a retry
   * can't race Dodo's own redelivery. `failed` and `needs_attention`
   * events can be retried; the attempt is audited.
   */
  async retryWebhookEvent(id: string, ctx: AdminContext): Promise<any> {
    const event = await this.prisma.webhookEvent.findUnique({
      where: { id },
      select: { id: true, status: true, eventType: true, restaurantId: true },
    });

    if (!event) {
      throw new NotFoundException('Webhook event not found');
    }
    if (event.status !== 'failed' && event.status !== 'needs_attention') {
      throw new BadRequestException(
        'Only failed or needs-attention webhook events can be retried',
      );
    }
    if (!(await this.billingWebhooks.reclaim(id, { force: true }))) {
      throw new ConflictException({
        code: 'WEBHOOK_IN_FLIGHT',
        message: 'That event is being processed right now. Try again shortly.',
      });
    }
    await this.audit(this.prisma, ctx, {
      action: 'admin.webhook.retry',
      targetType: 'webhook_event',
      targetId: id,
      restaurantId: event.restaurantId,
      before: { status: event.status, eventType: event.eventType },
    });

    let status: string;
    try {
      status = await this.billingWebhooks.process(id);
    } catch {
      status = 'failed';
    }
    this.logger.log(`Admin ${ctx.adminId} retried webhook ${id}: ${status}`);

    return this.prisma.webhookEvent.findUnique({
      where: { id },
      select: {
        id: true,
        eventType: true,
        status: true,
        attempts: true,
        errorMessage: true,
        processedAt: true,
        updatedAt: true,
      },
    });
  }

  // ==================== BULK ACTIONS ====================

  async bulkUserAction(
    dto: BulkUserActionDto,
    ctx: AdminContext,
  ): Promise<{
    processed: number;
    failed: number;
    failures: Array<{ id: string; reason: string }>;
  }> {
    let processed = 0;
    const failures: Array<{ id: string; reason: string }> = [];

    // Per user through the same path as the single-user routes (each its own
    // transaction with its audit row), so one failure never aborts the rest.
    for (const userId of dto.ids) {
      try {
        if (dto.action === BulkUserAction.BAN) {
          await this.adminBanUser(userId, { reason: dto.reason }, ctx);
        } else {
          await this.adminUnbanUser(userId, ctx);
        }
        processed++;
      } catch (error) {
        failures.push({
          id: userId,
          reason: error instanceof Error ? error.message : String(error),
        });
        this.logger.warn(
          `Bulk user action failed for user ${userId}: ${error}`,
        );
      }
    }

    this.logger.log(
      `Admin ${ctx.adminId} performed bulk ${dto.action} on ${processed} users (${failures.length} failed) [ip=${ctx.ipAddress}]`,
    );

    return { processed, failed: failures.length, failures };
  }

  /**
   * Platform ban (H1). Sets `User.banned` with reason and optional expiry (the
   * Better Auth admin plugin lifts a ban whose `banExpires` has passed), deletes
   * every session so the ban bites immediately rather than at the next sign-in,
   * and drops the user's cached business access. Membership rows are left
   * alone: the membership resolver refuses banned users, and an unban then
   * restores exactly the access they had.
   *
   * Recorded as one platform audit row in the same transaction (BE-PA-01);
   * it used to be copied onto each of the user's businesses only.
   */
  async adminBanUser(
    userId: string,
    dto: { reason?: string; expiresIn?: number },
    ctx: AdminContext,
  ): Promise<{ message: string; sessionsRevoked: number }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, banned: true },
    });
    if (!user) throw new NotFoundException('User not found');
    if (user.role === 'super_admin') {
      throw new ForbiddenException('Cannot ban a super admin account');
    }
    if (userId === ctx.adminId) {
      throw new BadRequestException('You cannot ban yourself');
    }

    const banExpires = dto.expiresIn
      ? new Date(Date.now() + dto.expiresIn * 1000)
      : null;

    const sessions = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          banned: true,
          banReason: dto.reason || null,
          banExpires,
        },
      });
      const deleted = await tx.session.deleteMany({ where: { userId } });
      await this.audit(tx, ctx, {
        action: 'admin.user.ban',
        targetType: 'user',
        targetId: userId,
        reason: dto.reason ?? null,
        before: { banned: !!user.banned },
        after: {
          banned: true,
          banExpires: banExpires?.toISOString() ?? null,
          sessionsRevoked: deleted.count,
        },
      });
      return deleted;
    });

    await invalidateUserAccess(this.cacheManager, this.prisma, userId);

    this.logger.log(
      `Admin ${ctx.adminId} banned user ${userId} (expires ${banExpires?.toISOString() ?? 'never'}, ${sessions.count} sessions revoked)`,
    );
    return {
      message: 'User banned successfully',
      sessionsRevoked: sessions.count,
    };
  }

  /**
   * Lift a platform ban. Clears `User.banned` only — membership status is never
   * touched (the legacy unban reactivated every membership, including ones an
   * owner had deliberately suspended).
   */
  async adminUnbanUser(
    userId: string,
    ctx: AdminContext,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, banned: true },
    });
    if (!user) throw new NotFoundException('User not found');

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { banned: false, banReason: null, banExpires: null },
      });
      await this.audit(tx, ctx, {
        action: 'admin.user.unban',
        targetType: 'user',
        targetId: userId,
        before: { banned: !!user.banned },
        after: { banned: false },
      });
    });

    await invalidateUserAccess(this.cacheManager, this.prisma, userId);

    this.logger.log(`Admin ${ctx.adminId} unbanned user ${userId}`);
    return { message: 'User unbanned successfully' };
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
        await this.prisma.$transaction(async (tx) => {
          const previous = await tx.restaurant.findUnique({
            where: { id: businessId },
            select: { status: true },
          });
          if (!previous) throw new NotFoundException('Business not found');
          await tx.restaurant.update({
            where: { id: businessId },
            data: { status },
          });
          await tx.auditLog.create({
            data: {
              restaurantId: businessId,
              userId: ctx.adminId,
              action: `admin.bulk_${dto.action}_business`,
              resource: 'business',
              resourceId: businessId,
              details: { newStatus: status } as object,
              ipAddress: ctx.ipAddress,
              userAgent: ctx.userAgent,
            },
          });
          await this.audit(tx, ctx, {
            action: `admin.business.bulk_${dto.action}`,
            targetType: 'business',
            targetId: businessId,
            restaurantId: businessId,
            before: { status: previous.status },
            after: { status },
          });
        });
        processed++;
        await invalidateBusinessAccess(
          this.cacheManager,
          this.prisma,
          businessId,
        );
      } catch (error) {
        failures.push({
          id: businessId,
          reason: error instanceof Error ? error.message : String(error),
        });
        this.logger.warn(
          `Bulk business action failed for business ${businessId}: ${error}`,
        );
      }
    }

    this.logger.log(
      `Admin ${ctx.adminId} performed bulk ${dto.action} on ${processed} businesses (${failures.length} failed) [ip=${ctx.ipAddress}]`,
    );

    return { processed, failed: failures.length, failures };
  }

  // ==================== PLAN MANAGEMENT ====================

  async getAllPlans(): Promise<any[]> {
    return this.prisma.subscriptionPlan.findMany({
      orderBy: { sortOrder: 'asc' },
      include: {
        _count: {
          select: { subscriptions: true },
        },
      },
    });
  }

  async getPlanDetail(id: string): Promise<any> {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
      include: {
        _count: {
          select: { subscriptions: true },
        },
      },
    });

    if (!plan) {
      throw new NotFoundException(`Plan with ID ${id} not found`);
    }

    // Live = trialing, active, past due or on hold (BE-PA-39: the old
    // "active only" count missed trials and mislabelled the total).
    const [
      liveSubscribers,
      trialingSubscribers,
      scheduledSubscribers,
      totalSubscribers,
    ] = await Promise.all([
      this.prisma.subscription.count({
        where: { planId: id, status: { in: [...LIVE_STATUSES] } },
      }),
      this.prisma.subscription.count({
        where: { planId: id, status: 'trialing' },
      }),
      this.prisma.subscription.count({
        where: { pendingPlanId: id, status: { in: [...LIVE_STATUSES] } },
      }),
      this.prisma.subscription.count({ where: { planId: id } }),
    ]);

    return {
      ...plan,
      activeSubscribers: liveSubscribers,
      liveSubscribers,
      trialingSubscribers,
      scheduledSubscribers,
      totalSubscribers,
    };
  }

  async createPlan(dto: CreatePlanDto, ctx: AdminContext): Promise<any> {
    // Validate unique name
    const existingName = await this.prisma.subscriptionPlan.findUnique({
      where: { name: dto.name },
    });
    if (existingName) {
      throw new BadRequestException(
        `A plan with name "${dto.name}" already exists`,
      );
    }

    // Validate unique slug
    const existingSlug = await this.prisma.subscriptionPlan.findUnique({
      where: { slug: dto.slug },
    });
    if (existingSlug) {
      throw new BadRequestException(
        `A plan with slug "${dto.slug}" already exists`,
      );
    }

    const plan = await this.prisma.$transaction(async (tx) => {
      const created = await tx.subscriptionPlan.create({
        data: {
          name: dto.name,
          slug: dto.slug,
          displayName: dto.displayName,
          description: dto.description || null,
          priceMonthly: dto.priceMonthly,
          priceYearly: dto.priceYearly ?? null,
          currency: dto.currency || 'INR',
          maxLocations: dto.maxLocations,
          maxTeamMembers: dto.maxTeamMembers,
          maxOrdersPerMonth: dto.maxOrdersPerMonth,
          features: dto.features,
          dodoProductId: dto.dodoProductId || null,
          isPublic: dto.isPublic ?? true,
          sortOrder: dto.sortOrder ?? 0,
        },
        include: {
          _count: {
            select: { subscriptions: true },
          },
        },
      });
      await this.audit(tx, ctx, {
        action: 'admin.plan.create',
        targetType: 'plan',
        targetId: created.id,
        after: {
          slug: created.slug,
          priceMonthly: created.priceMonthly.toFixed(2),
          currency: created.currency,
          maxTeamMembers: created.maxTeamMembers,
          maxOrdersPerMonth: created.maxOrdersPerMonth,
          isPublic: created.isPublic,
        },
      });
      return created;
    });

    this.logger.log(`Plan "${plan.name}" (${plan.id}) created`);

    return plan;
  }

  async updatePlan(
    id: string,
    dto: UpdatePlanDto,
    ctx: AdminContext,
  ): Promise<any> {
    const existing = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
      include: {
        _count: {
          select: { subscriptions: true },
        },
      },
    });

    if (!existing) {
      throw new NotFoundException(`Plan with ID ${id} not found`);
    }

    // Cannot change slug if plan has active subscribers
    if (dto.slug && dto.slug !== existing.slug) {
      const activeSubscribers = await this.prisma.subscription.count({
        where: { planId: id, status: { in: [...LIVE_STATUSES] } },
      });
      if (activeSubscribers > 0) {
        throw new BadRequestException(
          'Cannot change slug for a plan with active subscribers',
        );
      }
    }

    // Validate unique name if changed
    if (dto.name && dto.name !== existing.name) {
      const existingName = await this.prisma.subscriptionPlan.findUnique({
        where: { name: dto.name },
      });
      if (existingName) {
        throw new BadRequestException(
          `A plan with name "${dto.name}" already exists`,
        );
      }
    }

    // Validate unique slug if changed
    if (dto.slug && dto.slug !== existing.slug) {
      const existingSlug = await this.prisma.subscriptionPlan.findUnique({
        where: { slug: dto.slug },
      });
      if (existingSlug) {
        throw new BadRequestException(
          `A plan with slug "${dto.slug}" already exists`,
        );
      }
    }

    const plan = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.subscriptionPlan.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.slug !== undefined && { slug: dto.slug }),
          ...(dto.displayName !== undefined && {
            displayName: dto.displayName,
          }),
          ...(dto.description !== undefined && {
            description: dto.description,
          }),
          ...(dto.priceMonthly !== undefined && {
            priceMonthly: dto.priceMonthly,
          }),
          ...(dto.priceYearly !== undefined && {
            priceYearly: dto.priceYearly,
          }),
          ...(dto.currency !== undefined && { currency: dto.currency }),
          ...(dto.maxLocations !== undefined && {
            maxLocations: dto.maxLocations,
          }),
          ...(dto.maxTeamMembers !== undefined && {
            maxTeamMembers: dto.maxTeamMembers,
          }),
          ...(dto.maxOrdersPerMonth !== undefined && {
            maxOrdersPerMonth: dto.maxOrdersPerMonth,
          }),
          ...(dto.features !== undefined && { features: dto.features }),
          ...(dto.dodoProductId !== undefined && {
            dodoProductId: dto.dodoProductId,
          }),
          ...(dto.isPublic !== undefined && { isPublic: dto.isPublic }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        },
        include: {
          _count: {
            select: { subscriptions: true },
          },
        },
      });
      // Versioning and price freezes are phase B (D22); record what moved.
      await this.audit(tx, ctx, {
        action: 'admin.plan.update',
        targetType: 'plan',
        targetId: id,
        before: {
          slug: existing.slug,
          priceMonthly: existing.priceMonthly.toFixed(2),
          currency: existing.currency,
          dodoProductId: existing.dodoProductId ?? null,
          maxTeamMembers: existing.maxTeamMembers,
          maxOrdersPerMonth: existing.maxOrdersPerMonth,
          isPublic: existing.isPublic,
        },
        after: {
          updatedFields: Object.keys(dto).filter(
            (k) => (dto as Record<string, unknown>)[k] !== undefined,
          ),
          slug: updated.slug,
          priceMonthly: updated.priceMonthly.toFixed(2),
          currency: updated.currency,
          dodoProductId: updated.dodoProductId ?? null,
          maxTeamMembers: updated.maxTeamMembers,
          maxOrdersPerMonth: updated.maxOrdersPerMonth,
          isPublic: updated.isPublic,
        },
      });
      return updated;
    });

    this.logger.log(`Plan "${plan.name}" (${plan.id}) updated`);

    return plan;
  }

  async archivePlan(id: string, ctx: AdminContext): Promise<any> {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
    });

    if (!plan) {
      throw new NotFoundException(`Plan with ID ${id} not found`);
    }

    const newStatus = plan.status === 'active' ? 'archived' : 'active';

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.subscriptionPlan.update({
        where: { id },
        data: { status: newStatus },
        include: {
          _count: {
            select: { subscriptions: true },
          },
        },
      });
      await this.audit(tx, ctx, {
        action: 'admin.plan.archive_toggle',
        targetType: 'plan',
        targetId: id,
        before: { status: plan.status },
        after: { status: newStatus },
      });
      return row;
    });

    this.logger.log(
      `Plan "${updated.name}" (${updated.id}) status changed to ${newStatus}`,
    );

    return updated;
  }

  // ==================== IMPERSONATION ====================

  async startImpersonation(
    adminUserId: string,
    adminSessionId: string,
    targetUserId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<{
    sessionToken: string;
    targetUser: { id: string; name: string | null; email: string };
  }> {
    // Verify target user exists
    const targetUser = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, name: true, email: true, role: true },
    });

    if (!targetUser) {
      throw new NotFoundException('Target user not found');
    }

    // Cannot impersonate super admins
    if (targetUser.role === 'super_admin') {
      throw new ForbiddenException('Cannot impersonate a super admin');
    }

    // Check if admin already has an active impersonation session
    const existingImpersonation =
      await this.prisma.impersonationSession.findUnique({
        where: { adminSessionId },
      });

    if (existingImpersonation) {
      throw new BadRequestException(
        'You already have an active impersonation session. Stop it first.',
      );
    }

    // Generate a new session token and session ID for the impersonated session
    const impSessionToken = randomUUID();
    const impSessionId = randomUUID();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    await this.prisma.$transaction(async (tx) => {
      // Create a session for the target user in Better Auth's session table
      await tx.session.create({
        data: {
          id: impSessionId,
          token: impSessionToken,
          userId: targetUserId,
          expiresAt,
          ipAddress: context?.ipAddress || null,
          userAgent: context?.userAgent || null,
        },
      });

      // Create the ImpersonationSession record linking admin and impersonated sessions
      const imp = await tx.impersonationSession.create({
        data: {
          adminUserId,
          targetUserId,
          adminSessionId,
          impSessionId,
          expiresAt,
        },
      });
      // Impersonation itself is rebuilt in phase B (BE-PA-23); until then
      // every start is at least on the platform audit (BE-PA-01).
      await this.audit(
        tx,
        {
          adminId: adminUserId,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
        {
          action: 'admin.impersonation.start',
          targetType: 'impersonation',
          targetId: targetUserId,
          impersonationSessionId: imp.id,
          after: { expiresAt: expiresAt.toISOString() },
        },
      );
    });

    this.logger.log(
      `Admin ${adminUserId} started impersonation of user ${targetUserId} (${maskEmail(targetUser.email)}) [ip=${context?.ipAddress}]`,
    );

    return {
      sessionToken: impSessionToken,
      targetUser: {
        id: targetUser.id,
        name: targetUser.name,
        email: targetUser.email,
      },
    };
  }

  async stopImpersonation(
    adminSessionToken: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ success: boolean }> {
    // Find the admin's session by token
    const adminSession = await this.prisma.session.findUnique({
      where: { token: adminSessionToken },
    });

    if (!adminSession) {
      throw new BadRequestException('Admin session not found or expired');
    }

    // Find the impersonation session by admin session ID
    const impersonation = await this.prisma.impersonationSession.findUnique({
      where: { adminSessionId: adminSession.id },
    });

    if (!impersonation) {
      throw new BadRequestException('No active impersonation session found');
    }

    await this.prisma.$transaction(async (tx) => {
      // Delete the impersonated session from Better Auth's session table
      await tx.session.deleteMany({
        where: { id: impersonation.impSessionId },
      });

      // Delete the ImpersonationSession record
      await tx.impersonationSession.delete({
        where: { id: impersonation.id },
      });
      await this.audit(
        tx,
        {
          adminId: impersonation.adminUserId,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
        {
          action: 'admin.impersonation.stop',
          targetType: 'impersonation',
          targetId: impersonation.targetUserId,
          impersonationSessionId: impersonation.id,
        },
      );
    });

    this.logger.log(
      `Admin ${impersonation.adminUserId} stopped impersonation of user ${impersonation.targetUserId}`,
    );

    return { success: true };
  }

  async getSystemHealth(): Promise<{
    status: string;
    uptime: number;
    memory: { used: number; total: number; percentage: number };
    database: { connected: boolean; latencyMs: number };
    pendingWebhooks: number;
    failedWebhooks: number;
  }> {
    // Check database connectivity and latency
    let dbConnected = true;
    let dbLatency = 0;
    try {
      const start = Date.now();
      await this.prisma.$queryRaw`SELECT 1`;
      dbLatency = Date.now() - start;
    } catch {
      dbConnected = false;
    }

    // Webhook queue stats
    const [pendingWebhooks, failedWebhooks] = await Promise.all([
      this.prisma.webhookEvent.count({ where: { status: 'pending' } }),
      this.prisma.webhookEvent.count({ where: { status: 'failed' } }),
    ]);

    const mem = process.memoryUsage();

    return {
      status: dbConnected ? 'healthy' : 'degraded',
      uptime: process.uptime(),
      memory: {
        used: Math.round(mem.heapUsed / 1024 / 1024),
        total: Math.round(mem.heapTotal / 1024 / 1024),
        percentage: Math.round((mem.heapUsed / mem.heapTotal) * 100),
      },
      database: { connected: dbConnected, latencyMs: dbLatency },
      pendingWebhooks,
      failedWebhooks,
    };
  }

  async getRevenueBreakdown(
    startDate?: Date,
    endDate?: Date,
  ): Promise<{
    byMethod: Record<string, { count: number; amount: MoneyByCurrency }>;
    refundRate: { totalPayments: number; totalRefunds: number; rate: number };
    byPlan: Array<{
      planName: string;
      revenue: MoneyByCurrency;
      subscribers: number;
    }>;
  }> {
    const dateFilter: any = {};
    if (startDate) dateFilter.gte = startDate;
    if (endDate) dateFilter.lte = endDate;
    const createdAtFilter =
      Object.keys(dateFilter).length > 0 ? { createdAt: dateFilter } : {};

    // Revenue by payment method, split by currency. Aggregated in the database
    // rather than by loading every completed payment row into memory.
    const paymentGroups = await this.prisma.payment.groupBy({
      by: ['method', 'currency'],
      where: { status: 'completed', deletedAt: null, ...createdAtFilter },
      _count: { _all: true },
      _sum: { amount: true },
    });

    const byMethod: Record<string, { count: number; amount: MoneyByCurrency }> =
      {};
    for (const group of paymentGroups) {
      const method = group.method || 'unknown';
      const entry = (byMethod[method] ??= { count: 0, amount: {} });
      entry.count += group._count._all;
      entry.amount = mergeMoney(entry.amount, {
        [group.currency]: Number(group._sum.amount ?? 0),
      });
    }

    // Refund rate
    const totalPayments = await this.prisma.payment.count({
      where: { status: 'completed', deletedAt: null, ...createdAtFilter },
    });
    const totalRefunds = await this.prisma.refund.count({
      where: createdAtFilter,
    });
    const rate =
      totalPayments > 0
        ? Math.round((totalRefunds / totalPayments) * 10000) / 100
        : 0;

    // MRR by plan, from each live row's own Dodo recurring amount
    // (`mrrOfRow`: paying = Dodo, active or past due). A phase-A stand-in for
    // the ledger metrics of phase C; it no longer counts trials or multiplies
    // the display price (BE-PA-27). Money is in rupees per currency bucket.
    const plans = await this.prisma.subscriptionPlan.findMany({
      include: {
        subscriptions: {
          where: { status: { in: [...LIVE_STATUSES] } },
          select: {
            status: true,
            source: true,
            recurringAmountPaise: true,
            billingInterval: true,
            currency: true,
          },
        },
      },
    });

    const byPlan = plans.map((plan) => {
      let revenue: MoneyByCurrency = {};
      let subscribers = 0;
      for (const sub of plan.subscriptions) {
        const paise = mrrOfRow(sub);
        if (paise <= 0) continue;
        subscribers++;
        revenue = mergeMoney(revenue, { [sub.currency]: paise / 100 });
      }
      return {
        planName: plan.displayName || plan.name,
        revenue,
        subscribers,
      };
    });

    return {
      byMethod,
      refundRate: { totalPayments, totalRefunds, rate },
      byPlan,
    };
  }

  // ==================== PLATFORM SETTINGS ====================

  private readonly DEFAULT_SETTINGS: Record<string, string> = {
    'platform.name': 'RestaurantPro',
    'platform.support_email': '',
    'platform.maintenance_mode': 'false',
    'platform.registration_enabled': 'true',
    'platform.default_plan_slug': 'free',
    'platform.max_free_businesses': '1',
    'platform.require_email_verification': 'true',
  };

  async getPlatformSettings(): Promise<Record<string, string>> {
    const stored = await this.prisma.platformSetting.findMany();
    const settings = { ...this.DEFAULT_SETTINGS };
    for (const s of stored) {
      settings[s.key] = s.value;
    }
    return settings;
  }

  async updatePlatformSettings(
    updates: Record<string, string>,
    ctx: AdminContext,
  ): Promise<Record<string, string>> {
    // Only allow known setting keys
    const allowedKeys = Object.keys(this.DEFAULT_SETTINGS);
    const validUpdates = Object.entries(updates).filter(
      ([key, value]) => allowedKeys.includes(key) && typeof value === 'string',
    );

    if (validUpdates.length === 0) {
      throw new BadRequestException('No valid settings to update');
    }

    await this.prisma.$transaction(async (tx) => {
      const before = await tx.platformSetting.findMany({
        where: { key: { in: validUpdates.map(([k]) => k) } },
        select: { key: true, value: true },
      });
      for (const [key, value] of validUpdates) {
        await tx.platformSetting.upsert({
          where: { key },
          create: { key, value, updatedBy: ctx.adminId },
          update: { value, updatedBy: ctx.adminId },
        });
      }
      await this.audit(tx, ctx, {
        action: 'admin.settings.update',
        targetType: 'platform_settings',
        before: Object.fromEntries(before.map((b) => [b.key, b.value])),
        after: Object.fromEntries(validUpdates),
      });
    });

    return this.getPlatformSettings();
  }

  // ==================== USER MANAGEMENT (DEEP) ====================

  /**
   * Send the user a password-reset code through the email-OTP flow
   * (BE-PA-04, ADM-FR-20). The old route generated a "temporary password"
   * it never stored and returned it to the admin; it never worked.
   * Nothing secret is returned here.
   */
  async adminSendPasswordResetCode(
    userId: string,
    ctx: AdminContext,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const account = await this.prisma.account.findFirst({
      where: { userId, providerId: 'credential' },
      select: { id: true },
    });
    if (!account) {
      throw new BadRequestException(
        'User does not have a password-based account',
      );
    }

    await this.betterAuth.api.requestPasswordResetEmailOTP({
      body: { email: user.email },
    });

    await this.audit(this.prisma, ctx, {
      action: 'admin.user.send_reset_code',
      targetType: 'user',
      targetId: userId,
    });

    this.logger.log(`Admin ${ctx.adminId} sent a reset code to user ${userId}`);
    return { message: 'Reset code sent' };
  }

  async adminForceVerifyEmail(
    userId: string,
    ctx: AdminContext,
  ): Promise<{ id: string; emailVerified: boolean }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, emailVerified: true },
    });
    if (!user) throw new NotFoundException('User not found');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: { emailVerified: true },
        select: { id: true, emailVerified: true },
      });
      await this.audit(tx, ctx, {
        action: 'admin.user.force_verify_email',
        targetType: 'user',
        targetId: userId,
        before: { emailVerified: user.emailVerified },
        after: { emailVerified: true },
      });
      return updated;
    });
  }

  async adminDisable2FA(userId: string, ctx: AdminContext): Promise<any> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, twoFactorEnabled: true },
    });
    if (!user) throw new NotFoundException('User not found');

    // Delete TwoFactor record and disable on user
    await this.prisma.$transaction(async (tx) => {
      await tx.twoFactor.deleteMany({ where: { userId } });
      await tx.user.update({
        where: { id: userId },
        data: { twoFactorEnabled: false },
      });
      await this.audit(tx, ctx, {
        action: 'admin.user.disable_2fa',
        targetType: 'user',
        targetId: userId,
        before: { twoFactorEnabled: !!user.twoFactorEnabled },
        after: { twoFactorEnabled: false },
      });
    });

    return { message: '2FA disabled successfully' };
  }

  async adminListUserSessions(userId: string): Promise<any[]> {
    const sessions = await this.prisma.session.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    return sessions.map((s) => ({
      id: s.id,
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      isCurrent: false, // Can't determine from server side
    }));
  }

  async adminRevokeSession(
    userId: string,
    sessionId: string,
    ctx: AdminContext,
  ): Promise<void> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId },
      select: { id: true },
    });

    if (!session) throw new NotFoundException('Session not found');

    await this.prisma.$transaction(async (tx) => {
      await tx.session.delete({ where: { id: sessionId } });
      await this.audit(tx, ctx, {
        action: 'admin.user.revoke_session',
        targetType: 'session',
        targetId: sessionId,
        after: { userId },
      });
    });
  }

  async adminRevokeAllSessions(
    userId: string,
    ctx: AdminContext,
  ): Promise<{ count: number }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const deleted = await tx.session.deleteMany({ where: { userId } });
      await this.audit(tx, ctx, {
        action: 'admin.user.revoke_all_sessions',
        targetType: 'user',
        targetId: userId,
        after: { sessionsRevoked: deleted.count },
      });
      return deleted;
    });

    return { count: result.count };
  }

  async adminDeleteUser(userId: string, ctx: AdminContext): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        _count: { select: { ownedRestaurants: true } },
      },
    });

    if (!user) throw new NotFoundException('User not found');

    if (user.role === 'super_admin') {
      throw new ForbiddenException('Cannot delete a super admin account');
    }

    if (user._count.ownedRestaurants > 0) {
      throw new BadRequestException(
        'Cannot delete user who owns businesses. Transfer ownership first.',
      );
    }

    // Dropped first, while the memberships that say which entries exist are
    // still there to be read. The sessions go in the same transaction, so no
    // request can refill the cache afterwards.
    await invalidateUserAccess(this.cacheManager, this.prisma, userId);

    // Cascade: sessions, accounts, 2FA, business memberships. The audit row
    // carries the id only: the user's email and name are gone with them.
    await this.prisma.$transaction(async (tx) => {
      await tx.session.deleteMany({ where: { userId } });
      await tx.twoFactor.deleteMany({ where: { userId } });
      await tx.account.deleteMany({ where: { userId } });
      await tx.businessUser.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
      await this.audit(tx, ctx, {
        action: 'admin.user.delete',
        targetType: 'user',
        targetId: userId,
        before: { role: user.role ?? null },
      });
    });
  }

  // ==================== BUSINESS MANAGEMENT (DEEP) ====================

  /**
   * Move a business to a new owner. The new owner must exist and not be
   * banned (`NEW_OWNER_INVALID`, BE-PA-25). After commit the billing follows
   * the §3.6 rule (`handleOwnershipTransfer`: a trial ends; the old payer's
   * Dodo subscription is set to cancel at period end).
   */
  async adminTransferOwnership(
    businessId: string,
    newOwnerId: string,
    ctx: AdminContext,
  ): Promise<any> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { id: true, ownerId: true },
    });
    if (!business) throw new NotFoundException('Business not found');

    const newOwner = newOwnerId
      ? await this.prisma.user.findUnique({
          where: { id: newOwnerId },
          select: { id: true, banned: true },
        })
      : null;
    if (!newOwner || newOwner.banned) {
      throw new BadRequestException({
        code: 'NEW_OWNER_INVALID',
        message:
          'The new owner must be an existing account that is not banned.',
      });
    }

    const previousOwnerId = business.ownerId;

    await this.prisma.$transaction(async (tx) => {
      // Update business owner
      await tx.restaurant.update({
        where: { id: businessId },
        data: { ownerId: newOwnerId },
      });

      // Ensure new owner has a BusinessUser record with owner role
      await tx.businessUser.upsert({
        where: {
          restaurantId_userId: { userId: newOwnerId, restaurantId: businessId },
        },
        create: {
          userId: newOwnerId,
          restaurantId: businessId,
          role: 'restaurant_owner',
          status: 'active',
          permissions: [],
        },
        // `permissions: []` — an owner holds their full role; a list left
        // over from a previous role (e.g. staff) must not cap them (M2).
        update: {
          role: 'restaurant_owner',
          status: 'active',
          permissions: [],
        },
      });

      // Downgrade previous owner to manager (keep access, remove ownership)
      if (previousOwnerId && previousOwnerId !== newOwnerId) {
        await tx.businessUser.updateMany({
          where: { userId: previousOwnerId, restaurantId: businessId },
          // Owner permissions must not survive the demotion; [] is the
          // manager role defaults.
          data: { role: 'manager', permissions: [] },
        });
      }

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: ctx.adminId,
          action: 'admin.transfer_ownership',
          resource: 'business',
          resourceId: businessId,
          details: { previousOwnerId, newOwnerId } as object,
          ipAddress: ctx.ipAddress || null,
          userAgent: ctx.userAgent || null,
        },
      });
      await this.audit(tx, ctx, {
        action: 'admin.business.transfer_ownership',
        targetType: 'business',
        targetId: businessId,
        restaurantId: businessId,
        before: { ownerId: previousOwnerId },
        after: { ownerId: newOwnerId },
      });
    });

    await invalidateBusinessAccess(this.cacheManager, this.prisma, businessId);

    // Committed; billing follows the business (D3). A provider failure here
    // leaves the transfer in place and is logged for follow-up.
    try {
      await this.subscriptionService.handleOwnershipTransfer(
        businessId,
        newOwnerId,
      );
    } catch (err) {
      this.logger.warn(
        `Ownership transfer of ${businessId}: billing follow-up failed: ${err instanceof Error ? err.message : err}`,
      );
    }
    return { message: 'Ownership transferred successfully' };
  }

  async adminGetBusinessOrders(
    businessId: string,
    ctx: AdminContext,
    page: number = 1,
    limit: number = 20,
    status?: string,
  ): Promise<PaginatedResult<any>> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where: any = { restaurantId: businessId, deletedAt: null };
    if (status) where.status = status;

    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
        skip,
        include: {
          payments: {
            select: { id: true, amount: true, method: true, status: true },
          },
          staff: { select: { id: true, name: true } },
        },
      }),
      this.prisma.order.count({ where }),
    ]);
    await this.auditRead(ctx, 'orders', businessId);

    return {
      data: orders,
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  async adminGetBusinessPayments(
    businessId: string,
    ctx: AdminContext,
    page: number = 1,
    limit: number = 20,
  ): Promise<PaginatedResult<any>> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where = { restaurantId: businessId, deletedAt: null };

    const [payments, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
        skip,
        include: {
          order: { select: { orderNumber: true, status: true } },
        },
      }),
      this.prisma.payment.count({ where }),
    ]);
    await this.auditRead(ctx, 'payments', businessId);

    return {
      data: payments,
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  async adminGetBusinessAuditLogs(
    businessId: string,
    ctx: AdminContext,
    page: number = 1,
    limit: number = 50,
  ): Promise<PaginatedResult<any>> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where = { restaurantId: businessId };

    const [logs, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
        skip,
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    await this.auditRead(ctx, 'audit_logs', businessId);

    return {
      data: logs,
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }
}
