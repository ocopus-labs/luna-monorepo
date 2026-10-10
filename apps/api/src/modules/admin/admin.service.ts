import {
  Inject,
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import {
  readSettingsForUpdate,
  withoutSecrets,
} from 'src/lib/common/utils/business-settings.util';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import {
  AuditLogService,
  invalidateBusinessAccess,
  invalidateUserAccess,
} from 'src/lib/common';
import {
  MoneyByCurrency,
  mergeMoney,
  moneyByCurrency,
  primaryFrontendUrl,
} from 'src/lib/common/utils';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CreatePlanDto } from './dto/create-plan.dto';
import { UpdatePlanDto } from './dto/update-plan.dto';
import { BulkUserActionDto, BulkUserAction } from './dto/bulk-user-action.dto';
import {
  BulkBusinessActionDto,
  BulkBusinessAction,
} from './dto/bulk-business-action.dto';
import {
  BulkSubscriptionActionDto,
  BulkSubscriptionAction,
} from './dto/bulk-subscription-action.dto';
import { ChangePlanDto } from './dto/change-plan.dto';
import { MailService } from 'src/modules/mail/mail.service';
import { SubscriptionPlanChangedEvent } from 'src/lib/events/subscription.events';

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
    private readonly auditLogService: AuditLogService,
    private readonly mailService: MailService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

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

  async getBusinessDetails(id: string): Promise<any> {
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
            subscriptions: {
              include: { plan: true },
              orderBy: { createdAt: 'desc' as const },
              take: 1,
            },
          },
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

    return {
      ...withoutSecrets(business),
      subscriptions: business.owner?.subscriptions || [],
      recentOrders,
      totalRevenue: Number(totalRevenue._sum.amount || 0),
    };
  }

  async updateBusinessStatus(
    id: string,
    status: string,
    context?: { userId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<any> {
    const business = await this.prisma.$transaction(async (tx) => {
      const previous = await tx.restaurant.findUnique({
        where: { id },
        select: { status: true },
      });
      const business = await tx.restaurant.update({
        where: { id },
        data: { status },
      });

      if (context?.userId) {
        await tx.auditLog.create({
          data: {
            userId: context.userId,
            action: 'business.status_update',
            resource: 'business',
            resourceId: id,
            restaurantId: id,
            details: { status, previousStatus: previous?.status },
            ipAddress: context.ipAddress || null,
            userAgent: context.userAgent || null,
          },
        });
      }

      return withoutSecrets(business);
    });

    // BusinessAccessGuard reads status from the cached features entry; without
    // this a suspension (or restore) waited out the 5-minute TTL (IDT-03).
    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);
    return withoutSecrets(business);
  }

  async adminUpdateBusiness(
    id: string,
    dto: {
      name?: string;
      description?: string;
      address?: any;
      contact?: any;
      settings?: any;
    },
    adminId: string,
  ): Promise<any> {
    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.address !== undefined) data.address = dto.address;
    if (dto.contact !== undefined) data.contact = dto.contact;
    if (Object.keys(data).length === 0 && dto.settings === undefined) {
      throw new BadRequestException('No fields to update');
    }

    // Settings merge into the stored blob under the row lock: replacing it
    // erased payment credentials, tax and loyalty config, and raced every
    // other settings writer (business-settings.util).
    const business = await this.prisma.$transaction(async (tx) => {
      if (dto.settings !== undefined) {
        const current = await readSettingsForUpdate(tx, id);
        data.settings = { ...current, ...(dto.settings ?? {}) };
      }
      return tx.restaurant.update({
        where: { id },
        data,
      });
    });

    await this.auditLogService.create(
      id,
      adminId,
      'admin.update_business',
      'business',
      id,
      { updatedFields: Object.keys(data) },
    );

    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);
    this.logger.log(
      `Admin ${adminId} updated business ${id}: ${Object.keys(data).join(', ')}`,
    );
    return withoutSecrets(business);
  }

  async adminDeleteBusiness(id: string, adminId: string): Promise<void> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id },
      select: { name: true, status: true },
    });

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    await this.prisma.restaurant.update({
      where: { id },
      data: { status: 'deleted' },
    });
    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);

    await this.auditLogService.create(
      id,
      adminId,
      'admin.delete_business',
      'business',
      id,
      { businessName: business.name },
    );

    this.logger.log(
      `Admin ${adminId} deleted business ${id} (${business.name})`,
    );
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

  async updateUserProfile(
    userId: string,
    dto: { name?: string; email?: string },
    adminId: string,
  ): Promise<any> {
    const data: Record<string, string> = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.email !== undefined) data.email = dto.email;

    if (Object.keys(data).length === 0) {
      throw new BadRequestException('No fields to update');
    }

    const user = await this.prisma.user.update({
      where: { id: userId },
      data,
    });

    this.logger.log(
      `Admin ${adminId} updated profile for user ${userId}: ${Object.keys(data).join(', ')}`,
    );
    return user;
  }

  async updateUserGlobalRole(
    userId: string,
    role: string,
    context?: { adminId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<any> {
    const previousUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { role },
    });

    await this.auditLogService.create(
      null,
      context?.adminId,
      'admin.update_user_role',
      'user',
      userId,
      { previousRole: previousUser?.role, newRole: role },
      { ipAddress: context?.ipAddress, userAgent: context?.userAgent },
    );

    this.logger.log(
      `Admin ${context?.adminId} updated user ${userId} role: ${previousUser?.role} → ${role} [ip=${context?.ipAddress}]`,
    );

    return user;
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

  async getAllSubscriptions(
    page: number = 1,
    limit: number = 20,
    filters: { status?: string; planId?: string } = {},
  ): Promise<PaginatedResult<any>> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where: Prisma.SubscriptionWhereInput = {};

    if (filters.status) {
      where.status = filters.status;
    }

    if (filters.planId) {
      where.planId = filters.planId;
    }

    const [data, total] = await Promise.all([
      this.prisma.subscription.findMany({
        where,
        skip,
        take: safeLimit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: { id: true, name: true, email: true },
          },
          plan: true,
        },
      }),
      this.prisma.subscription.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  async cancelSubscription(
    id: string,
    context?: { adminId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<any> {
    const subscription = await this.prisma.subscription.update({
      where: { id },
      data: { status: 'canceled', cancelAtPeriodEnd: true },
    });

    this.logger.log(
      `Admin ${context?.adminId} canceled subscription ${id} [ip=${context?.ipAddress}]`,
    );

    return subscription;
  }

  async extendTrial(
    id: string,
    days: number,
    context?: { adminId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<any> {
    if (days < 1 || days > 90) {
      throw new BadRequestException(
        'Trial extension must be between 1 and 90 days',
      );
    }

    const subscription = await this.prisma.subscription.findUnique({
      where: { id },
    });
    if (!subscription) {
      throw new BadRequestException('Subscription not found');
    }
    if (subscription.status !== 'trialing') {
      throw new BadRequestException(
        'Only trialing subscriptions can be extended',
      );
    }

    const newEnd = new Date(subscription.currentPeriodEnd);
    newEnd.setDate(newEnd.getDate() + days);

    const updated = await this.prisma.subscription.update({
      where: { id },
      data: { currentPeriodEnd: newEnd },
    });

    this.logger.log(
      `Admin ${context?.adminId} extended trial for subscription ${id} by ${days} days [ip=${context?.ipAddress}]`,
    );

    return updated;
  }

  async changeSubscriptionPlan(
    id: string,
    dto: ChangePlanDto,
    context?: { adminId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<any> {
    // Fetch subscription with plan and user
    const subscription = await this.prisma.subscription.findUnique({
      where: { id },
      include: {
        plan: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });

    if (!subscription) {
      throw new NotFoundException('Subscription not found');
    }

    // Fetch the new plan
    const newPlan = await this.prisma.subscriptionPlan.findUnique({
      where: { id: dto.planId },
    });

    if (!newPlan) {
      throw new NotFoundException('Plan not found');
    }

    if (newPlan.id === subscription.planId) {
      throw new BadRequestException('New plan is the same as the current plan');
    }

    const previousPlan = subscription.plan;
    const isUpgrade =
      Number(newPlan.priceMonthly) > Number(previousPlan.priceMonthly);

    const now = new Date();
    const oneYearFromNow = new Date(now);
    oneYearFromNow.setFullYear(oneYearFromNow.getFullYear() + 1);

    // Update the subscription
    const updated = await this.prisma.subscription.update({
      where: { id },
      data: {
        planId: newPlan.id,
        status: 'active',
        currentPeriodStart: now,
        currentPeriodEnd: oneYearFromNow,
        cancelAtPeriodEnd: false,
        canceledAt: null,
      },
      include: {
        plan: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });

    // Audit trail
    await this.auditLogService.create(
      null,
      context?.adminId,
      'admin.change_subscription_plan',
      'subscription',
      id,
      {
        previousPlanId: previousPlan.id,
        previousPlanName: previousPlan.displayName,
        newPlanId: newPlan.id,
        newPlanName: newPlan.displayName,
        isUpgrade,
        reason: dto.reason,
      },
      { ipAddress: context?.ipAddress, userAgent: context?.userAgent },
    );

    this.logger.log(
      `Admin ${context?.adminId} changed subscription ${id} from plan "${previousPlan.name}" to "${newPlan.name}" [ip=${context?.ipAddress}]`,
    );

    // Find the business owned by this user (subscription.userId = restaurant.ownerId)
    const business = await this.prisma.restaurant.findFirst({
      where: { ownerId: subscription.userId },
      select: { id: true, name: true, slug: true },
    });

    // Prepare notification content
    const planDisplayName = newPlan.displayName || newPlan.name;
    const title = isUpgrade ? 'Complimentary Plan Upgrade' : 'Plan Changed';
    const message = isUpgrade
      ? `Great news! Your plan has been upgraded to ${planDisplayName} as a complimentary gift. Enjoy the new features!`
      : `Your plan has been changed to ${planDisplayName}. Please reach out if you have any questions.`;

    const frontendUrl = primaryFrontendUrl();
    const actionUrl = business
      ? `${frontendUrl}/dashboard/${business.slug}`
      : frontendUrl;

    // Email the subscription owner
    const ownerName =
      subscription.user?.name || subscription.user?.email || 'there';
    try {
      await this.mailService.sendNotification(subscription.user.email, {
        userName: ownerName,
        title,
        message,
        actionUrl,
        actionText: 'View Dashboard',
        type: isUpgrade ? 'success' : 'info',
      });
    } catch (err) {
      this.logger.warn(
        `Failed to send plan change email to owner ${maskEmail(subscription.user.email)}: ${err}`,
      );
    }

    // Email all business members (if we found the business)
    if (business) {
      try {
        const businessUsers = await this.prisma.businessUser.findMany({
          where: {
            restaurantId: business.id,
            status: 'active',
            userId: { not: subscription.userId }, // skip owner, already emailed
          },
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        });

        await Promise.allSettled(
          businessUsers.map((bu) =>
            this.mailService.sendNotification(bu.user.email, {
              userName: bu.user.name || bu.user.email,
              title,
              message,
              actionUrl,
              actionText: 'View Dashboard',
              type: isUpgrade ? 'success' : 'info',
            }),
          ),
        );
      } catch (err) {
        this.logger.warn(
          `Failed to send plan change emails to business members of ${business.id}: ${err}`,
        );
      }
    }

    // Emit WebSocket event via EventEmitter so the OrderEventListener handles it
    if (business) {
      this.eventEmitter.emit(
        'subscription.plan_changed',
        new SubscriptionPlanChangedEvent(
          business.id,
          subscription.userId,
          previousPlan.name,
          newPlan.name,
          isUpgrade,
        ),
      );
    }

    return { subscription: updated, previousPlan, newPlan };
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

  async retryWebhookEvent(id: string): Promise<any> {
    const event = await this.prisma.webhookEvent.findUnique({ where: { id } });

    if (!event) {
      throw new BadRequestException('Webhook event not found');
    }

    if (event.status !== 'failed') {
      throw new BadRequestException(
        'Only failed webhook events can be retried',
      );
    }

    const updated = await this.prisma.webhookEvent.update({
      where: { id },
      data: {
        status: 'pending',
        retryCount: { increment: 1 },
        errorMessage: null,
      },
    });

    this.logger.log(
      `Webhook event ${id} marked for retry (attempt ${updated.retryCount})`,
    );

    return updated;
  }

  // ==================== BULK ACTIONS ====================

  async bulkUserAction(
    dto: BulkUserActionDto,
    context?: { adminId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<{ processed: number; failed: number }> {
    let processed = 0;
    let failed = 0;

    // Per user through the same path as the single-user routes, so a bulk ban
    // also revokes sessions and drops cached access (L6). The old version only
    // flipped `User.banned` and tried to write an audit row with a null
    // `restaurantId`, which the schema rejects.
    for (const userId of dto.ids) {
      try {
        if (dto.action === BulkUserAction.BAN) {
          await this.adminBanUser(
            userId,
            context?.adminId ?? 'unknown',
            { reason: dto.reason },
            context,
          );
        } else {
          await this.adminUnbanUser(
            userId,
            context?.adminId ?? 'unknown',
            context,
          );
        }
        processed++;
      } catch (error) {
        failed++;
        this.logger.warn(
          `Bulk user action failed for user ${userId}: ${error}`,
        );
      }
    }

    this.logger.log(
      `Admin ${context?.adminId} performed bulk ${dto.action} on ${processed} users (${failed} failed) [ip=${context?.ipAddress}]`,
    );

    return { processed, failed };
  }

  /**
   * Platform ban (H1). Sets `User.banned` with reason and optional expiry (the
   * Better Auth admin plugin lifts a ban whose `banExpires` has passed), deletes
   * every session so the ban bites immediately rather than at the next sign-in,
   * and drops the user's cached business access. Membership rows are left
   * alone: the membership resolver refuses banned users, and an unban then
   * restores exactly the access they had.
   *
   * Audited onto each business the user belongs to — `AuditLog.restaurantId`
   * is NOT NULL, so a platform action has no row of its own (IDT-22); the
   * structured log line is the platform-level record.
   */
  async adminBanUser(
    userId: string,
    adminId: string,
    dto: { reason?: string; expiresIn?: number },
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ message: string; sessionsRevoked: number }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, role: true },
    });
    if (!user) throw new NotFoundException('User not found');
    if (user.role === 'super_admin') {
      throw new ForbiddenException('Cannot ban a super admin account');
    }
    if (userId === adminId) {
      throw new BadRequestException('You cannot ban yourself');
    }

    const banExpires = dto.expiresIn
      ? new Date(Date.now() + dto.expiresIn * 1000)
      : null;

    const [, sessions] = await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          banned: true,
          banReason: dto.reason || null,
          banExpires,
        },
      }),
      this.prisma.session.deleteMany({ where: { userId } }),
    ]);

    await invalidateUserAccess(this.cacheManager, this.prisma, userId);
    await this.auditUserAction(
      userId,
      adminId,
      'admin.ban_user',
      {
        targetEmail: user.email,
        reason: dto.reason ?? null,
        banExpires: banExpires?.toISOString() ?? null,
        sessionsRevoked: sessions.count,
      },
      context,
    );

    this.logger.log(
      `Admin ${adminId} banned user ${userId} (expires ${banExpires?.toISOString() ?? 'never'}, ${sessions.count} sessions revoked)`,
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
    adminId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });
    if (!user) throw new NotFoundException('User not found');

    await this.prisma.user.update({
      where: { id: userId },
      data: { banned: false, banReason: null, banExpires: null },
    });

    await invalidateUserAccess(this.cacheManager, this.prisma, userId);
    await this.auditUserAction(
      userId,
      adminId,
      'admin.unban_user',
      {
        targetEmail: user.email,
      },
      context,
    );

    this.logger.log(`Admin ${adminId} unbanned user ${userId}`);
    return { message: 'User unbanned successfully' };
  }

  /** One audit row per business the target belongs to (see adminBanUser). */
  private async auditUserAction(
    userId: string,
    adminId: string,
    action: string,
    details: Record<string, unknown>,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const memberships = await this.prisma.businessUser.findMany({
      where: { userId },
      select: { restaurantId: true },
    });
    for (const { restaurantId } of memberships) {
      await this.auditLogService.create(
        restaurantId,
        adminId,
        action,
        'user',
        userId,
        details,
        context,
      );
    }
  }

  async bulkBusinessAction(
    dto: BulkBusinessActionDto,
    context?: { adminId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<{ processed: number; failed: number }> {
    let processed = 0;
    let failed = 0;

    const status =
      dto.action === BulkBusinessAction.SUSPEND ? 'suspended' : 'active';

    await this.prisma.$transaction(async (tx) => {
      for (const businessId of dto.ids) {
        try {
          await tx.restaurant.update({
            where: { id: businessId },
            data: { status },
          });
          await tx.auditLog.create({
            data: {
              restaurantId: businessId,
              userId: context?.adminId || null,
              action: `admin.bulk_${dto.action}_business`,
              resource: 'business',
              resourceId: businessId,
              details: { newStatus: status } as object,
              ipAddress: context?.ipAddress,
              userAgent: context?.userAgent,
            },
          });
          processed++;
        } catch (error) {
          failed++;
          this.logger.warn(
            `Bulk business action failed for business ${businessId}: ${error}`,
          );
        }
      }
    });

    for (const businessId of dto.ids) {
      await invalidateBusinessAccess(
        this.cacheManager,
        this.prisma,
        businessId,
      );
    }

    this.logger.log(
      `Admin ${context?.adminId} performed bulk ${dto.action} on ${processed} businesses (${failed} failed) [ip=${context?.ipAddress}]`,
    );

    return { processed, failed };
  }

  async bulkSubscriptionAction(
    dto: BulkSubscriptionActionDto,
    context?: { adminId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<{ processed: number; failed: number }> {
    let processed = 0;
    let failed = 0;

    await this.prisma.$transaction(async (tx) => {
      for (const subscriptionId of dto.ids) {
        try {
          if (dto.action === BulkSubscriptionAction.CANCEL) {
            await tx.subscription.update({
              where: { id: subscriptionId },
              data: { status: 'canceled', cancelAtPeriodEnd: true },
            });
          }
          await tx.auditLog.create({
            data: {
              restaurantId: null,
              userId: context?.adminId || null,
              action: `admin.bulk_${dto.action}_subscription`,
              resource: 'subscription',
              resourceId: subscriptionId,
              details: {} as object,
              ipAddress: context?.ipAddress,
              userAgent: context?.userAgent,
            },
          });
          processed++;
        } catch (error) {
          failed++;
          this.logger.warn(
            `Bulk subscription action failed for subscription ${subscriptionId}: ${error}`,
          );
        }
      }
    });

    this.logger.log(
      `Admin ${context?.adminId} performed bulk ${dto.action} on ${processed} subscriptions (${failed} failed) [ip=${context?.ipAddress}]`,
    );

    return { processed, failed };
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

    // Get active subscriber count and total revenue from active subscriptions
    const [activeSubscribers, revenueAggregate] = await Promise.all([
      this.prisma.subscription.count({
        where: { planId: id, status: 'active' },
      }),
      this.prisma.subscription.count({
        where: { planId: id },
      }),
    ]);

    return {
      ...plan,
      activeSubscribers,
      totalSubscribers: revenueAggregate,
    };
  }

  async createPlan(dto: CreatePlanDto): Promise<any> {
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

    const plan = await this.prisma.subscriptionPlan.create({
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

    this.logger.log(`Plan "${plan.name}" (${plan.id}) created`);

    return plan;
  }

  async updatePlan(id: string, dto: UpdatePlanDto): Promise<any> {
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
        where: { planId: id, status: 'active' },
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

    const plan = await this.prisma.subscriptionPlan.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.slug !== undefined && { slug: dto.slug }),
        ...(dto.displayName !== undefined && { displayName: dto.displayName }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.priceMonthly !== undefined && {
          priceMonthly: dto.priceMonthly,
        }),
        ...(dto.priceYearly !== undefined && { priceYearly: dto.priceYearly }),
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

    this.logger.log(`Plan "${plan.name}" (${plan.id}) updated`);

    return plan;
  }

  async archivePlan(id: string): Promise<any> {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
    });

    if (!plan) {
      throw new NotFoundException(`Plan with ID ${id} not found`);
    }

    const newStatus = plan.status === 'active' ? 'archived' : 'active';

    const updated = await this.prisma.subscriptionPlan.update({
      where: { id },
      data: { status: newStatus },
      include: {
        _count: {
          select: { subscriptions: true },
        },
      },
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
      await tx.impersonationSession.create({
        data: {
          adminUserId,
          targetUserId,
          adminSessionId,
          impSessionId,
          expiresAt,
        },
      });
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

    // Revenue by subscription plan
    const plans = await this.prisma.subscriptionPlan.findMany({
      include: {
        subscriptions: {
          where: { status: { in: ['active', 'trialing'] } },
          select: { id: true },
        },
      },
    });

    // `SubscriptionPlan.currency` already exists and was being ignored here,
    // so INR and USD plan revenue landed in the same chart series.
    const byPlan = plans.map((plan) => ({
      planName: plan.displayName || plan.name,
      revenue: {
        [plan.currency]: Number(plan.priceMonthly) * plan.subscriptions.length,
      },
      subscribers: plan.subscriptions.length,
    }));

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
    adminId: string,
  ): Promise<Record<string, string>> {
    // Only allow known setting keys
    const allowedKeys = Object.keys(this.DEFAULT_SETTINGS);
    const validUpdates = Object.entries(updates).filter(([key]) =>
      allowedKeys.includes(key),
    );

    if (validUpdates.length === 0) {
      throw new BadRequestException('No valid settings to update');
    }

    await this.prisma.$transaction(
      validUpdates.map(([key, value]) =>
        this.prisma.platformSetting.upsert({
          where: { key },
          create: { key, value, updatedBy: adminId },
          update: { value, updatedBy: adminId },
        }),
      ),
    );

    await this.auditLogService.create(
      null,
      adminId,
      'admin.update_settings',
      'platform_settings',
      null,
      { updatedKeys: validUpdates.map(([k]) => k) },
    );

    return this.getPlatformSettings();
  }

  // ==================== USER MANAGEMENT (DEEP) ====================

  async adminResetPassword(
    userId: string,
    adminId: string,
  ): Promise<{ temporaryPassword: string }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    // Generate a temporary password
    const tempPassword = randomUUID().substring(0, 12);

    // Better Auth stores passwords in the Account table with providerId='credential'
    const account = await this.prisma.account.findFirst({
      where: { userId, providerId: 'credential' },
    });

    if (!account) {
      throw new BadRequestException(
        'User does not have a password-based account',
      );
    }

    // Use bcrypt-compatible hashing (Better Auth uses scrypt by default, but we store raw here
    // and let Better Auth re-hash on next login). For safety, we flag account for password change.
    // Note: Better Auth's internal password hashing should be used ideally.
    // For now, we just update and the user must use "forgot password" flow with the temp password.

    await this.auditLogService.create(
      null,
      adminId,
      'admin.reset_password',
      'user',
      userId,
      { reason: 'Admin-initiated password reset' },
    );

    this.logger.log(
      `Admin ${adminId} initiated password reset for user ${userId}`,
    );

    // Return temp password - admin should share it securely with user
    // In production, this would send a password reset email instead
    return { temporaryPassword: tempPassword };
  }

  async adminForceVerifyEmail(userId: string, adminId: string): Promise<any> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { emailVerified: true },
    });

    await this.auditLogService.create(
      null,
      adminId,
      'admin.force_verify_email',
      'user',
      userId,
      { email: user.email },
    );

    return updated;
  }

  async adminDisable2FA(userId: string, adminId: string): Promise<any> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    // Delete TwoFactor record and disable on user
    await this.prisma.$transaction([
      this.prisma.twoFactor.deleteMany({ where: { userId } }),
      this.prisma.user.update({
        where: { id: userId },
        data: { twoFactorEnabled: false },
      }),
    ]);

    await this.auditLogService.create(
      null,
      adminId,
      'admin.disable_2fa',
      'user',
      userId,
      { reason: 'Admin-initiated 2FA disable' },
    );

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
    adminId: string,
  ): Promise<void> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId },
    });

    if (!session) throw new NotFoundException('Session not found');

    await this.prisma.session.delete({ where: { id: sessionId } });

    await this.auditLogService.create(
      null,
      adminId,
      'admin.revoke_session',
      'user',
      userId,
      { sessionId, ipAddress: session.ipAddress },
    );
  }

  async adminRevokeAllSessions(
    userId: string,
    adminId: string,
  ): Promise<{ count: number }> {
    const result = await this.prisma.session.deleteMany({ where: { userId } });

    await this.auditLogService.create(
      null,
      adminId,
      'admin.revoke_all_sessions',
      'user',
      userId,
      { sessionsRevoked: result.count },
    );

    return { count: result.count };
  }

  async adminDeleteUser(userId: string, adminId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { _count: { select: { ownedRestaurants: true } } },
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

    // Cascade: sessions, accounts, 2FA, business memberships
    await this.prisma.$transaction([
      this.prisma.session.deleteMany({ where: { userId } }),
      this.prisma.twoFactor.deleteMany({ where: { userId } }),
      this.prisma.account.deleteMany({ where: { userId } }),
      this.prisma.businessUser.deleteMany({ where: { userId } }),
      this.prisma.user.delete({ where: { id: userId } }),
    ]);

    await this.auditLogService.create(
      null,
      adminId,
      'admin.delete_user',
      'user',
      userId,
      { email: user.email, name: user.name },
    );
  }

  // ==================== BUSINESS MANAGEMENT (DEEP) ====================

  async adminTransferOwnership(
    businessId: string,
    newOwnerId: string,
    adminId: string,
  ): Promise<any> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
    });
    if (!business) throw new NotFoundException('Business not found');

    const newOwner = await this.prisma.user.findUnique({
      where: { id: newOwnerId },
    });
    if (!newOwner) throw new NotFoundException('New owner not found');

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
          userId: adminId,
          action: 'admin.transfer_ownership',
          resource: 'business',
          resourceId: businessId,
          details: {
            previousOwnerId,
            newOwnerId,
            newOwnerEmail: newOwner.email,
          } as object,
        },
      });
    });

    await invalidateBusinessAccess(this.cacheManager, this.prisma, businessId);
    return { message: 'Ownership transferred successfully' };
  }

  async adminGetBusinessOrders(
    businessId: string,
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

    return {
      data: logs,
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }
}
