import {
  BadGatewayException,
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
  billingConfig,
  LIVE_STATUSES,
  openBillingField,
  mrrOfRow,
  writePlatformAudit,
  type AuditRecord,
  type PlatformAuditEntry,
  type PlatformAuditTx,
} from 'src/lib/billing';
import {
  BILLING_GATEWAY,
  BillingNoticeService,
  BillingWebhookService,
  SubscriptionService,
  type BillingGateway,
} from 'src/modules/subscription';
import { decryptField } from 'src/lib/crypto/field-encryption';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { invalidateBusinessAccess, invalidateUserAccess } from 'src/lib/common';
import {
  MoneyByCurrency,
  mergeMoney,
  moneyByCurrency,
  primaryFrontendUrl,
} from 'src/lib/common/utils';
import { Prisma } from '@prisma/client';
import { maskEmail, maskPhone } from 'src/lib/common/utils/pii-mask';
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
  /** Live plan slug. */
  plan?: string;
  /** Live billing status (`trialing`, `active`, `past_due`, `on_hold`). */
  billingStatus?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface PlatformAuditFilters {
  actor?: string;
  /** Prefix match (`admin.billing`, `admin.impersonation`). */
  action?: string;
  targetType?: string;
  target?: string;
  businessId?: string;
  from?: Date;
  to?: Date;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function asJsonRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/**
 * End-customer contact on an admin order row (D19): name initial and a
 * masked phone, never the address, email or the order's tracking token.
 */
export function maskedOrderCustomer(
  customerInfo: unknown,
  deliveryAddress: string | null,
) {
  const info = asRecord(customerInfo);
  const name = typeof info.name === 'string' ? info.name.trim() : '';
  const phone = typeof info.phone === 'string' ? info.phone : '';
  return {
    initial: name ? `${name[0].toUpperCase()}.` : null,
    phoneMasked: (() => {
      if (!phone) return null;
      const open = decryptField(phone);
      // A failed decrypt returns '' in production: no mask from ciphertext.
      return open ? maskPhone(open) : null;
    })(),
    hasEmail: typeof info.email === 'string' && !!info.email,
    hasDeliveryAddress: !!deliveryAddress,
  };
}

export interface UserListFilters {
  banned?: boolean;
  twoFactor?: boolean;
  search?: string;
  role?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface SubscriptionListFilters {
  businessId?: string;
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

/** Plan fields frozen while a plan has live or scheduled subscribers (D22). */
export const FROZEN_PLAN_FIELDS = [
  'slug',
  'priceMonthly',
  'priceYearly',
  'currency',
  'dodoProductId',
  'maxTeamMembers',
  'maxOrdersPerMonth',
  'maxLocations',
] as const;

/** Fields of `dto` whose value differs from the stored plan. */
export function changedPlanFields(
  existing: Record<string, unknown>,
  dto: Record<string, unknown>,
): string[] {
  const norm = (v: unknown) =>
    v === null || v === undefined
      ? null
      : typeof v === 'object' && 'toFixed' in (v as object)
        ? Number((v as { toFixed(n: number): string }).toFixed(2))
        : typeof v === 'number'
          ? Number(v.toFixed(2))
          : v;
  return Object.keys(dto).filter((k) => {
    const next = dto[k];
    if (next === undefined) return false;
    if (typeof next === 'object' && next !== null) {
      return JSON.stringify(next) !== JSON.stringify(existing[k]);
    }
    return norm(next) !== norm(existing[k]);
  });
}

/** Keys whose values never reach the console from a webhook payload. */
const REDACTED_PAYLOAD_KEYS = new Set([
  'email',
  'name',
  'phone',
  'phone_number',
  'customer_name',
  'customer_email',
  'billing',
  'address',
  'street',
  'zipcode',
  'tax_id',
  'customer_business_name',
  'card_last_four',
  'card_network',
  'card_type',
  'card_issuing_country',
  'card_holder_name',
  'payment_link',
  'invoice_url',
  // Razorpay and Stripe payloads (stored raw by their webhook handlers).
  'contact',
  'vpa',
  'last4',
  'receipt_email',
  'notes',
  'metadata',
  'shipping',
  'billing_details',
  'bank_account',
  'wallet',
  // Tenant audit `details` written by order flows.
  'customername',
  'customerphone',
  'customeremail',
  'deliveryaddress',
  'customer_phone',
]);

const EMAIL_RE = /[^\s@"',;<>()]+@[^\s@"',;<>()]+\.[^\s@"',;<>()]+/g;
// 10+ digits, optionally with a + and separators: a phone, a card or a UPI id.
const PHONE_RE = /\+?\d[\d\s-]{8,}\d/g;

/** A string with anything that looks like an email or phone masked. */
function scrubString(v: string): string {
  return v.replace(EMAIL_RE, '[redacted]').replace(PHONE_RE, '[redacted]');
}

/** A webhook payload with customer contact, card and tax details masked. */
export function redactWebhookPayload(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[…]';
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => redactWebhookPayload(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] =
        REDACTED_PAYLOAD_KEYS.has(k.toLowerCase()) && v !== null && v !== ''
          ? '[redacted]'
          : redactWebhookPayload(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') return scrubString(value);
  return value;
}

/** GSTIN masked for admin screens: first 2 and last 1 kept. */
export function maskGstin(gstin: string | null | undefined): string | null {
  if (!gstin) return null;
  if (gstin.length <= 3) return '•'.repeat(gstin.length);
  return gstin.slice(0, 2) + '•'.repeat(gstin.length - 3) + gstin.slice(-1);
}

export interface WebhookEventFilters {
  businessId?: string;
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
    private readonly notices: BillingNoticeService,
    @Inject(BILLING_GATEWAY) private readonly gateway: BillingGateway,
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

    const where = this.businessWhere(filters);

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

    const plans = await this.livePlansFor(data.map((b) => b.id));
    return {
      // Platform staff don't need the tenants' gateway secrets either.
      data: data.map((b) => ({
        ...withoutSecrets(b),
        billing: plans.get(b.id) ?? {
          plan: 'Free',
          slug: 'free',
          status: 'active',
          source: 'free',
        },
      })),
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  /** pa02 filters: status (incl. deleted), type, search, plan, billing status. */
  private businessWhere(
    filters: BusinessListFilters,
  ): Prisma.RestaurantWhereInput {
    const where: Prisma.RestaurantWhereInput = {};
    if (filters.status) where.status = filters.status;
    if (filters.type) where.type = filters.type;
    if (filters.search) {
      where.OR = [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { slug: { contains: filters.search, mode: 'insensitive' } },
      ];
    }
    if (filters.plan || filters.billingStatus) {
      where.subscriptions = {
        some: {
          status: filters.billingStatus
            ? filters.billingStatus
            : { in: [...LIVE_STATUSES] },
          ...(filters.plan ? { plan: { slug: filters.plan } } : {}),
        },
      };
    }
    return where;
  }

  /**
   * Business detail for the console. A read of tenant data: one
   * `admin.read.business` platform audit row per call (§8).
   */
  async getBusinessDetails(id: string, ctx: AdminContext): Promise<any> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        slug: true,
        type: true,
        status: true,
        description: true,
        createdAt: true,
        updatedAt: true,
        featureGraceExpiresAt: true,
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

    const [recentOrders, revenue] = await Promise.all([
      this.prisma.order.findMany({
        where: { restaurantId: id },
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
        where: { restaurantId: id, status: 'completed', deletedAt: null },
        _sum: { amount: true },
      }),
    ]);

    await this.audit(this.prisma, ctx, {
      action: 'admin.read.business',
      targetType: 'business',
      targetId: id,
      restaurantId: id,
    });

    const live = business.subscriptions.find((s) =>
      (LIVE_STATUSES as readonly string[]).includes(s.status),
    );
    return {
      ...business,
      businessUsers: business.businessUsers.map((m) => ({
        ...m,
        user: m.user
          ? { id: m.user.id, name: m.user.name, email: maskEmail(m.user.email) }
          : null,
      })),
      subscriptions: business.subscriptions.map((sub) => ({
        id: sub.id,
        status: sub.status,
        source: sub.source,
        plan: sub.plan,
        currentPeriodEnd: sub.currentPeriodEnd,
        trialEnd: sub.trialEnd,
        compUntil: sub.compUntil,
        cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
        hasDodoSubscription: !!sub.dodoSubscriptionId,
        createdAt: sub.createdAt,
        endedAt: sub.endedAt,
      })),
      liveSubscriptionId: live?.id ?? null,
      recentOrders,
      completedPayments: revenue.map((r) => ({
        currency: r.currency,
        amount: Number(r._sum.amount ?? 0).toFixed(2),
      })),
    };
  }

  async updateBusinessStatus(
    id: string,
    status: string,
    ctx: AdminContext,
    reason?: string,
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
        reason: reason ?? null,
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

    const where = this.userWhere(filters);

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
          twoFactorEnabled: true,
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

  /** pa04 filters: banned, role, 2FA, search. */
  private userWhere(filters: UserListFilters): Prisma.UserWhereInput {
    const where: Prisma.UserWhereInput = {};
    if (filters.banned !== undefined) where.banned = filters.banned;
    if (filters.twoFactor !== undefined) {
      where.twoFactorEnabled = filters.twoFactor ? true : { not: true };
    }
    if (filters.search) {
      where.OR = [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { email: { contains: filters.search, mode: 'insensitive' } },
      ];
    }
    if (filters.role) {
      where.role =
        filters.role === 'user' ? { not: 'super_admin' } : filters.role;
    }
    return where;
  }

  async getUserDetails(id: string): Promise<any> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        emailVerified: true,
        image: true,
        role: true,
        banned: true,
        banReason: true,
        banExpires: true,
        twoFactorEnabled: true,
        deletionRequestedAt: true,
        createdAt: true,
        updatedAt: true,
        accounts: { select: { providerId: true } },
        businessUsers: {
          select: {
            role: true,
            status: true,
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
          take: 100,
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
          take: 100,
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

    const [plans, paying] = await Promise.all([
      this.livePlansFor(user.ownedRestaurants.map((b) => b.id)),
      this.prisma.subscription.count({
        where: {
          billingUserId: id,
          dodoSubscriptionId: { not: null },
          status: { in: [...LIVE_STATUSES] },
        },
      }),
    ]);

    return {
      ...user,
      accounts: undefined,
      sessions: undefined,
      authMethods: user.accounts.map((a) => a.providerId),
      lastLogin: user.sessions[0]?.createdAt || null,
      ownedRestaurants: user.ownedRestaurants.map((b) => ({
        ...b,
        billing: plans.get(b.id) ?? {
          plan: 'Free',
          slug: 'free',
          status: 'active',
          source: 'free',
        },
      })),
      paidSubscriptions: paying,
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
   * Granting super_admin needs step-up (checked by the controller, §8).
   */
  async updateUserGlobalRole(
    userId: string,
    role: 'user' | 'super_admin',
    ctx: AdminContext,
    reason?: string,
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
        reason: reason ?? null,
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
      needsBusiness: false,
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

    const where = this.subscriptionWhere(filters);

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

  private subscriptionWhere(
    filters: SubscriptionListFilters,
  ): Prisma.SubscriptionWhereInput {
    return {
      status: filters.status ? filters.status : { in: [...LIVE_STATUSES] },
      ...(filters.planId ? { planId: filters.planId } : {}),
      ...(filters.source ? { source: filters.source } : {}),
      ...(filters.businessId ? { restaurantId: filters.businessId } : {}),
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
  ): Promise<PaginatedResult<any> & { needsAttention: number }> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const skip = (page - 1) * safeLimit;

    const where: Prisma.WebhookEventWhereInput = {
      ...(filters.provider ? { provider: filters.provider } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.businessId ? { restaurantId: filters.businessId } : {}),
      ...(filters.eventType
        ? { eventType: { contains: filters.eventType, mode: 'insensitive' } }
        : {}),
      ...(filters.startDate || filters.endDate
        ? {
            createdAt: {
              ...(filters.startDate ? { gte: filters.startDate } : {}),
              ...(filters.endDate ? { lt: filters.endDate } : {}),
            },
          }
        : {}),
    };

    const [rows, total, attention] = await Promise.all([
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
          attempts: true,
          processedAt: true,
          errorMessage: true,
          restaurantId: true,
          dodoSubscriptionId: true,
          nextAttemptAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.webhookEvent.count({ where }),
      this.prisma.webhookEvent.count({
        where: { status: { in: ['needs_attention', 'failed'] } },
      }),
    ]);
    const names = await this.businessNames(rows.map((r) => r.restaurantId));

    return {
      data: rows.map((r) => ({
        ...r,
        businessName: r.restaurantId
          ? (names.get(r.restaurantId) ?? null)
          : null,
      })),
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
      needsAttention: attention,
    };
  }

  private async businessNames(ids: Array<string | null>) {
    const unique = [...new Set(ids.filter(Boolean))] as string[];
    if (unique.length === 0) return new Map<string, string>();
    const rows = await this.prisma.restaurant.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name] as const));
  }

  /**
   * pa14: one event, its payload redacted (customer contact, card details,
   * addresses and tax ids never reach the console, D19), its attempts and
   * the linked subscription.
   */
  async getWebhookEventDetail(id: string): Promise<any> {
    const event = await this.prisma.webhookEvent.findUnique({
      where: { id },
    });
    if (!event) return null;
    const [subscription, names] = await Promise.all([
      event.dodoSubscriptionId
        ? this.prisma.subscription.findUnique({
            where: { dodoSubscriptionId: event.dodoSubscriptionId },
            select: {
              id: true,
              status: true,
              source: true,
              restaurantId: true,
              plan: { select: { slug: true, displayName: true } },
            },
          })
        : Promise.resolve(null),
      this.businessNames([event.restaurantId]),
    ]);
    return {
      ...event,
      payload: redactWebhookPayload(event.payload),
      businessName: event.restaurantId
        ? (names.get(event.restaurantId) ?? null)
        : null,
      subscription,
    };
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
    const plans = await this.prisma.subscriptionPlan.findMany({
      orderBy: [{ sortOrder: 'asc' }, { version: 'asc' }],
      include: {
        _count: {
          select: { subscriptions: true },
        },
      },
    });
    const [live, scheduled] = await Promise.all([
      this.prisma.subscription.groupBy({
        by: ['planId'],
        where: { status: { in: [...LIVE_STATUSES] } },
        _count: { _all: true },
      }),
      this.prisma.subscription.groupBy({
        by: ['pendingPlanId'],
        where: {
          status: { in: [...LIVE_STATUSES] },
          pendingPlanId: { not: null },
        },
        _count: { _all: true },
      }),
    ]);
    const liveOf = new Map(live.map((r) => [r.planId, r._count._all]));
    const schedOf = new Map(
      scheduled.map((r) => [r.pendingPlanId, r._count._all]),
    );
    return plans.map((p) => {
      const liveSubscribers = liveOf.get(p.id) ?? 0;
      const scheduledSubscribers = schedOf.get(p.id) ?? 0;
      return {
        ...p,
        liveSubscribers,
        scheduledSubscribers,
        // D22: price, product and limits frozen while anyone is on it.
        frozen: liveSubscribers + scheduledSubscribers > 0,
      };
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

    const [supersedes, supersededBy] = await Promise.all([
      plan.supersedesPlanId
        ? this.prisma.subscriptionPlan.findUnique({
            where: { id: plan.supersedesPlanId },
            select: { id: true, slug: true, displayName: true, version: true },
          })
        : Promise.resolve(null),
      this.prisma.subscriptionPlan.findFirst({
        where: { supersedesPlanId: plan.id },
        orderBy: { version: 'desc' },
        select: { id: true, slug: true, displayName: true, version: true },
      }),
    ]);
    return {
      ...plan,
      activeSubscribers: liveSubscribers,
      liveSubscribers,
      trialingSubscribers,
      scheduledSubscribers,
      totalSubscribers,
      frozen: liveSubscribers + scheduledSubscribers > 0,
      frozenFields: [...FROZEN_PLAN_FIELDS],
      supersedes,
      supersededBy,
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

    if (dto.dodoProductId) {
      await this.validateDodoProduct(dto.dodoProductId, {
        priceMonthly: dto.priceMonthly,
        currency: dto.currency || 'INR',
      });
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
          maxLocations: dto.maxLocations ?? -1,
          maxTeamMembers: dto.maxTeamMembers,
          maxOrdersPerMonth: dto.maxOrdersPerMonth,
          features: dto.features ?? {},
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

    // D22: with live or scheduled subscribers, slug, price, currency,
    // product and limits are frozen; a change is a new version.
    const subscribers = await this.planSubscriberCount(id);
    const changed = changedPlanFields(
      existing as unknown as Record<string, unknown>,
      dto as unknown as Record<string, unknown>,
    );
    const frozen = changed.filter((f) =>
      (FROZEN_PLAN_FIELDS as readonly string[]).includes(f),
    );
    if (subscribers > 0 && frozen.length > 0) {
      throw new ConflictException({
        code: 'PLAN_FROZEN',
        message:
          'People are on this plan, so its price, product and limits are frozen. Create a new version instead.',
        details: { fields: frozen, subscribers },
      });
    }
    const nextProduct =
      dto.dodoProductId !== undefined
        ? dto.dodoProductId
        : existing.dodoProductId;
    if (
      nextProduct &&
      (changed.includes('dodoProductId') ||
        changed.includes('priceMonthly') ||
        changed.includes('currency'))
    ) {
      await this.validateDodoProduct(
        nextProduct,
        {
          priceMonthly: dto.priceMonthly ?? Number(existing.priceMonthly),
          currency: dto.currency ?? existing.currency,
        },
        id,
      );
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
    if (
      newStatus === 'archived' &&
      (plan.slug === 'free' || plan.slug === billingConfig().trialPlanSlug)
    ) {
      throw new ConflictException({
        code: 'PLAN_PROTECTED',
        message:
          plan.slug === 'free'
            ? 'The Free plan can’t be archived.'
            : 'The trial plan can’t be archived while trials start on it.',
      });
    }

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

  /**
   * Delete a user (BE-PA-24). Refused (`USER_DELETE_BLOCKED`) while they own
   * a business or pay for a live Dodo plan: transfer the businesses and
   * cancel the plans first, so nobody keeps being charged and no business
   * loses its owner. Otherwise the account is **anonymised**, not
   * hard-deleted: sign-in, sessions, 2FA and memberships go, the row stays
   * as an id with a placeholder email, so orders, audit rows and billing
   * history that point at it stay intact.
   */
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

    const paying = await this.prisma.subscription.count({
      where: {
        billingUserId: userId,
        dodoSubscriptionId: { not: null },
        status: { in: [...LIVE_STATUSES] },
        cancelAtPeriodEnd: false,
      },
    });
    if (user._count.ownedRestaurants > 0 || paying > 0) {
      throw new ConflictException({
        code: 'USER_DELETE_BLOCKED',
        message:
          user._count.ownedRestaurants > 0
            ? 'This user owns businesses. Transfer them first.'
            : 'This user pays for a plan. Cancel it at period end first.',
        details: {
          ownedBusinesses: user._count.ownedRestaurants,
          paidSubscriptions: paying,
        },
      });
    }

    // Dropped first, while the memberships that say which entries exist are
    // still there to be read. The sessions go in the same transaction, so no
    // request can refill the cache afterwards.
    await invalidateUserAccess(this.cacheManager, this.prisma, userId);

    await this.prisma.$transaction(async (tx) => {
      // Re-checked inside the transaction: a checkout or business created
      // since the check above must still block the delete.
      const [owns, pays] = await Promise.all([
        tx.restaurant.count({ where: { ownerId: userId } }),
        tx.subscription.count({
          where: {
            billingUserId: userId,
            dodoSubscriptionId: { not: null },
            status: { in: [...LIVE_STATUSES] },
            cancelAtPeriodEnd: false,
          },
        }),
      ]);
      if (owns > 0 || pays > 0) {
        throw new ConflictException({
          code: 'USER_DELETE_BLOCKED',
          message: 'This user now owns a business or pays for a plan.',
          details: { ownedBusinesses: owns, paidSubscriptions: pays },
        });
      }
      // The same steps as the DSR erasure (auth/anonymization.service.ts):
      // invitations to the address are cancelled and redacted before the
      // email is overwritten; API keys, push tokens, franchise membership
      // and pending verifications go with the sign-in.
      const current = await tx.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      const placeholder = `deleted+${userId}@deleted.invalid`;
      if (current) {
        const invited = current.email.trim().toLowerCase();
        await tx.teamInvitation.updateMany({
          where: { email: invited, status: 'pending' },
          data: { status: 'cancelled', cancelledAt: new Date() },
        });
        await tx.teamInvitation.updateMany({
          where: { OR: [{ email: invited }, { acceptedByUserId: userId }] },
          data: { email: placeholder, message: null },
        });
        await tx.verification.deleteMany({
          where: { identifier: { contains: invited } },
        });
      }
      await tx.apiKey.updateMany({
        where: { userId },
        data: { isActive: false },
      });
      await tx.deviceToken.deleteMany({ where: { userId } });
      await tx.franchiseUser.deleteMany({ where: { userId } });
      await tx.session.deleteMany({ where: { userId } });
      await tx.twoFactor.deleteMany({ where: { userId } });
      await tx.account.deleteMany({ where: { userId } });
      await tx.businessUser.deleteMany({ where: { userId } });
      await tx.user.update({
        where: { id: userId },
        data: {
          email: placeholder,
          name: null,
          image: null,
          emailVerified: false,
          twoFactorEnabled: false,
          banned: true,
          banReason: 'Account deleted by platform admin',
          banExpires: null,
          preferences: Prisma.DbNull,
          dodoCustomerId: null,
          deletionRequestedAt: new Date(),
        },
      });
      // The audit row carries the id only: the email and name are gone.
      await this.audit(tx, ctx, {
        action: 'admin.user.delete',
        targetType: 'user',
        targetId: userId,
        before: { role: user.role ?? null },
        after: { anonymised: true },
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
    reason: string,
  ): Promise<any> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { id: true, ownerId: true },
    });
    if (!business) throw new NotFoundException('Business not found');

    const newOwner = newOwnerId
      ? await this.prisma.user.findUnique({
          where: { id: newOwnerId },
          select: {
            id: true,
            banned: true,
            email: true,
            deletionRequestedAt: true,
            role: true,
          },
        })
      : null;
    if (
      !newOwner ||
      newOwner.banned ||
      newOwner.deletionRequestedAt ||
      newOwner.id === business.ownerId
    ) {
      throw new BadRequestException({
        code: 'NEW_OWNER_INVALID',
        message:
          newOwner && newOwner.id === business.ownerId
            ? 'That account already owns this business.'
            : 'The new owner must be an existing, active account that is not banned or being deleted.',
      });
    }

    const previousOwnerId = business.ownerId;

    // §3.6, Dodo first: the old payer's paid plan is set to cancel at period
    // end before anything moves. If Dodo refuses, nothing is transferred, so
    // the old owner is never left paying for a business they don't own.
    const live = await this.prisma.subscription.findFirst({
      where: { restaurantId: businessId, status: { in: [...LIVE_STATUSES] } },
      select: {
        id: true,
        dodoSubscriptionId: true,
        billingUserId: true,
        cancelAtPeriodEnd: true,
      },
    });
    const cancelOldPayer =
      !!live?.dodoSubscriptionId &&
      live.billingUserId !== newOwnerId &&
      !live.cancelAtPeriodEnd;
    if (cancelOldPayer) {
      try {
        await this.gateway.setCancelAtPeriodEnd(live.dodoSubscriptionId!, true);
      } catch {
        throw new BadGatewayException({
          code: 'BILLING_PROVIDER_ERROR',
          message:
            "Dodo didn't accept cancelling the previous owner's plan. Nothing was transferred; try again in a minute.",
        });
      }
    }

    await this.prisma.$transaction(async (tx) => {
      if (cancelOldPayer) {
        await tx.subscription.update({
          where: { id: live!.id },
          data: { cancelAtPeriodEnd: true },
        });
      }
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
        reason: reason ?? null,
        before: { ownerId: previousOwnerId },
        after: { ownerId: newOwnerId, oldPayerCancelScheduled: cancelOldPayer },
      });
    });

    await invalidateBusinessAccess(this.cacheManager, this.prisma, businessId);

    // Committed; the rest is local (a trial ends with the transfer; the
    // Dodo cancel is already done above, so this never calls Dodo again).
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
    // §3.6: the new owner is asked to choose a plan before a paid plan the
    // previous owner pays for ends (templated notice, MAIL_DELIVERY aware).
    await this.notifyNewOwner(businessId, newOwner.id).catch((err) =>
      this.logger.warn(
        `Ownership transfer of ${businessId}: new-owner notice failed: ${err instanceof Error ? err.message : err}`,
      ),
    );
    return { message: 'Ownership transferred successfully' };
  }

  private async notifyNewOwner(businessId: string, newOwnerId: string) {
    const [business, live] = await Promise.all([
      this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { name: true, slug: true, type: true },
      }),
      this.prisma.subscription.findFirst({
        where: { restaurantId: businessId, status: { in: [...LIVE_STATUSES] } },
        select: {
          source: true,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: true,
          billingUserId: true,
          plan: { select: { displayName: true } },
        },
      }),
    ]);
    if (!business || !live || live.billingUserId === newOwnerId) return;
    if (live.source !== 'dodo' || !live.cancelAtPeriodEnd) return;
    const owner = await this.prisma.user.findUnique({
      where: { id: newOwnerId },
      select: { email: true },
    });
    if (!owner) return;
    const ends = live.currentPeriodEnd
      ? new Intl.DateTimeFormat('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }).format(live.currentPeriodEnd)
      : 'the end of the billing period';
    const url = `${primaryFrontendUrl()}/${business.type}/${business.slug}/settings/billing`;
    await this.notices.deliver(
      `ownership_transfer:${businessId}:${newOwnerId}`,
      newOwnerId,
      businessId,
      async () => ({
        email: owner.email,
        data: {
          subject: `You now own ${business.name}: choose its plan`,
          preheader: `The current plan ends on ${ends}`,
          heading: `You now own ${business.name}`,
          paragraphs: [
            `${business.name} was moved to your account. Its ${live.plan.displayName} plan is paid by the previous owner and ends on ${ends}.`,
            'Choose a plan before then to keep its features; otherwise it moves to Free.',
          ],
          actions: [{ label: 'Choose a plan', url }],
        },
      }),
    );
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
        // Explicit select (BE-PA-21): no customerInfo/address, no tracking
        // token; the customer is an initial and a masked phone (D19).
        select: {
          id: true,
          orderNumber: true,
          status: true,
          paymentStatus: true,
          orderType: true,
          orderChannel: true,
          currency: true,
          pricing: true,
          createdAt: true,
          customerInfo: true,
          deliveryAddress: true,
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
      data: orders.map(({ customerInfo, deliveryAddress, pricing, ...o }) => ({
        ...o,
        total: (() => {
          const t = asRecord(pricing).total;
          return typeof t === 'number' || typeof t === 'string'
            ? Number(t).toFixed(2)
            : null;
        })(),
        customer: maskedOrderCustomer(customerInfo, deliveryAddress),
      })),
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
        // Explicit select (BE-PA-21): never gatewayResponse, customerInfo or
        // the billing address.
        select: {
          id: true,
          paymentNumber: true,
          orderNumber: true,
          amount: true,
          currency: true,
          method: true,
          status: true,
          gatewayType: true,
          processedAt: true,
          createdAt: true,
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
      data: logs.map((l) => ({
        ...l,
        // Order flows put the customer's name in `details`: scrubbed (D19).
        details: redactWebhookPayload(l.details) as Record<
          string,
          unknown
        > | null,
        user: l.user
          ? { id: l.user.id, name: l.user.name, email: maskEmail(l.user.email) }
          : null,
      })),
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  // ==================== PHASE B: PII, EXPORTS, AUDIT, PLANS ====================

  /**
   * Reveal one order's customer details (D19): decrypted server-side for
   * this response only, refused without a reason, audited per reveal. The
   * tracking token and payment method never leave.
   */
  async revealOrderCustomer(
    businessId: string,
    orderId: string,
    reason: string,
    ctx: AdminContext,
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId },
      select: { id: true, customerInfo: true, deliveryAddress: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    const info = asRecord(order.customerInfo);
    const open = (v: unknown) =>
      typeof v === 'string' && v ? decryptField(v) || null : null;
    await this.audit(this.prisma, ctx, {
      action: 'admin.reveal.order_customer',
      targetType: 'order',
      targetId: orderId,
      restaurantId: businessId,
      reason,
      after: {
        fields: ['name', 'phone', 'email', 'deliveryAddress'].filter((f) =>
          f === 'deliveryAddress' ? !!order.deliveryAddress : !!info[f],
        ),
      },
    });
    return {
      orderId: order.id,
      name: open(info.name),
      phone: open(info.phone),
      email: open(info.email),
      deliveryAddress: open(order.deliveryAddress),
    };
  }

  // ── Overview (pa01) ────────────────────────────────────────────────────

  /**
   * pa01, phase B: the figures an operator scans and the attention list.
   * MRR is the INR bucket of paying Dodo rows' monthly-normalised recurring
   * amount (ex-GST, paise); other currencies are never added in. "Active
   * businesses" are active and took an order in the last 30 days. Revenue
   * movement, churn and collected money are phase C (pa10).
   */
  async getOverview(now = new Date()) {
    const in48h = new Date(now.getTime() + 48 * 3_600_000);
    const since30 = new Date(now.getTime() - 30 * 86_400_000);
    const [
      paying,
      activeTrials,
      onHoldRows,
      pastDueEnding,
      pastDue,
      activeBusinesses,
      webhooks,
      attentionWebhooks,
      recentBusinesses,
      recentUsers,
    ] = await Promise.all([
      this.prisma.subscription.findMany({
        where: { source: 'dodo', status: { in: ['active', 'past_due'] } },
        select: {
          restaurantId: true,
          status: true,
          source: true,
          currency: true,
          recurringAmountPaise: true,
          billingInterval: true,
        },
      }),
      this.prisma.subscription.count({
        where: { status: 'trialing', trialEnd: { gt: now } },
      }),
      this.prisma.subscription.findMany({
        where: { status: 'on_hold' },
        orderBy: { updatedAt: 'desc' },
        take: 10,
        select: {
          id: true,
          updatedAt: true,
          restaurantId: true,
          restaurant: { select: { name: true } },
          plan: { select: { displayName: true } },
        },
      }),
      this.prisma.subscription.findMany({
        where: { status: 'past_due', pastDueEndsAt: { lte: in48h } },
        orderBy: { pastDueEndsAt: 'asc' },
        take: 10,
        select: {
          id: true,
          pastDueEndsAt: true,
          restaurantId: true,
          restaurant: { select: { name: true } },
          plan: { select: { displayName: true } },
        },
      }),
      this.prisma.subscription.count({ where: { status: 'past_due' } }),
      this.prisma.restaurant.count({
        where: {
          status: 'active',
          orders: { some: { createdAt: { gte: since30 } } },
        },
      }),
      this.prisma.webhookEvent.count({
        where: { status: { in: ['needs_attention', 'failed'] } },
      }),
      this.prisma.webhookEvent.findMany({
        where: { status: { in: ['needs_attention', 'failed'] } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          eventType: true,
          status: true,
          createdAt: true,
          restaurantId: true,
        },
      }),
      this.prisma.restaurant.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          name: true,
          type: true,
          status: true,
          createdAt: true,
        },
      }),
      this.prisma.user.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, name: true, email: true, createdAt: true },
      }),
    ]);
    const inr = paying.filter((r) => r.currency === 'INR');
    const mrrPaise = inr.reduce((sum, r) => sum + mrrOfRow(r), 0);
    const atRiskMrrPaise = inr
      .filter((r) => r.status === 'past_due')
      .reduce((sum, r) => sum + mrrOfRow(r), 0);
    const payingBusinesses = new Set(
      inr.filter((r) => mrrOfRow(r) > 0).map((r) => r.restaurantId),
    ).size;
    const onHold = await this.prisma.subscription.count({
      where: { status: 'on_hold' },
    });
    const names = await this.businessNames(
      attentionWebhooks.map((w) => w.restaurantId),
    );
    const attention = [
      ...onHoldRows.map((r) => ({
        kind: 'on_hold',
        id: `sub:${r.id}`,
        label: `${r.plan.displayName} on hold`,
        businessId: r.restaurantId,
        businessName: r.restaurant?.name ?? null,
        at: r.updatedAt,
        targetId: r.id,
      })),
      ...pastDueEnding.map((r) => ({
        kind: 'past_due_ending',
        id: `sub:${r.id}`,
        label: `${r.plan.displayName} payment grace ends`,
        businessId: r.restaurantId,
        businessName: r.restaurant?.name ?? null,
        at: r.pastDueEndsAt,
        targetId: r.id,
      })),
      ...attentionWebhooks.map((w) => ({
        kind: 'webhook',
        id: `wh:${w.id}`,
        label: `${w.eventType} ${w.status === 'failed' ? 'failed' : 'needs attention'}`,
        businessId: w.restaurantId,
        businessName: w.restaurantId
          ? (names.get(w.restaurantId) ?? null)
          : null,
        at: w.createdAt,
        targetId: w.id,
      })),
    ];
    return {
      asOf: now,
      figures: {
        mrrPaise,
        payingBusinesses,
        activeTrials,
        pastDue,
        onHold,
        atRiskMrrPaise,
        activeBusinesses,
        webhooksNeedingAttention: webhooks,
      },
      attention,
      recentBusinesses,
      recentUsers,
    };
  }

  // ── Streamed exports (BE-PA-30) ────────────────────────────────────────

  /** Businesses in id order, one batch (pa02 export). */
  async exportBusinessesBatch(
    filters: BusinessListFilters,
    cursor: string | null,
    take: number,
  ) {
    const rows = await this.prisma.restaurant.findMany({
      where: this.businessWhere(filters),
      orderBy: { id: 'asc' },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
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
    const plans = await this.livePlansFor(rows.map((r) => r.id));
    return {
      rows: rows.map((b) => [
        b.name,
        b.type,
        b.owner?.name || b.owner?.email || '',
        plans.get(b.id)?.plan ?? 'Free',
        plans.get(b.id)?.status ?? '',
        b.status,
        b.createdAt.toISOString().slice(0, 10),
        b._count.orders,
        b._count.businessUsers,
      ]),
      next: rows.length === take ? rows[rows.length - 1].id : null,
    };
  }

  /** Users in id order, one batch (pa04 export). */
  async exportUsersBatch(
    filters: UserListFilters,
    cursor: string | null,
    take: number,
  ) {
    const rows = await this.prisma.user.findMany({
      where: this.userWhere(filters),
      orderBy: { id: 'asc' },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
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
        u.emailVerified ? 'Yes' : 'No',
        u.twoFactorEnabled ? 'Yes' : 'No',
        u.banned ? 'Yes' : 'No',
        u.createdAt.toISOString().slice(0, 10),
        u._count.ownedRestaurants,
        u._count.businessUsers,
      ]),
      next: rows.length === take ? rows[rows.length - 1].id : null,
    };
  }

  /** Subscriptions in id order, one batch (pa06 export; payer masked). */
  async exportSubscriptionsBatch(
    filters: SubscriptionListFilters,
    cursor: string | null,
    take: number,
  ) {
    const rows = await this.prisma.subscription.findMany({
      where: this.subscriptionWhere(filters),
      orderBy: { id: 'asc' },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: AdminService.SUBSCRIPTION_ROW_INCLUDE,
    });
    return {
      rows: rows.map((r) => {
        const sub = AdminService.toSubscriptionRow(r);
        return [
          sub.businessName ?? '',
          sub.payerEmailMasked ?? '',
          sub.plan.displayName,
          sub.status,
          sub.source,
          (sub.mrrPaise / 100).toFixed(2),
          sub.currentPeriodEnd
            ? new Date(sub.currentPeriodEnd).toISOString().slice(0, 10)
            : '',
          sub.dodoSubscriptionId ?? '',
        ];
      }),
      next: rows.length === take ? rows[rows.length - 1].id : null,
    };
  }

  /** Tenant audit logs in id order, one batch (actor emails masked). */
  async exportAuditLogsBatch(
    filters: {
      userId?: string;
      resource?: string;
      action?: string;
      startDate?: Date;
      endDate?: Date;
      restaurantId?: string;
    },
    cursor: string | null,
    take: number,
  ) {
    const where: Prisma.AuditLogWhereInput = {
      ...(filters.userId ? { userId: filters.userId } : {}),
      ...(filters.resource ? { resource: filters.resource } : {}),
      ...(filters.action ? { action: filters.action } : {}),
      ...(filters.restaurantId ? { restaurantId: filters.restaurantId } : {}),
      ...(filters.startDate || filters.endDate
        ? {
            createdAt: {
              ...(filters.startDate ? { gte: filters.startDate } : {}),
              ...(filters.endDate ? { lt: filters.endDate } : {}),
            },
          }
        : {}),
    };
    const rows = await this.prisma.auditLog.findMany({
      where,
      orderBy: { id: 'asc' },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        createdAt: true,
        action: true,
        resource: true,
        ipAddress: true,
        user: { select: { email: true } },
        restaurant: { select: { name: true } },
      },
    });
    return {
      rows: rows.map((l) => [
        l.createdAt.toISOString(),
        l.user?.email ? maskEmail(l.user.email) : 'System',
        l.action,
        l.resource,
        l.restaurant?.name ?? '',
        l.ipAddress ?? '',
      ]),
      next: rows.length === take ? rows[rows.length - 1].id : null,
    };
  }

  // ── Platform audit (pa15) ──────────────────────────────────────────────

  private platformAuditWhere(
    filters: PlatformAuditFilters,
  ): Prisma.PlatformAuditLogWhereInput {
    return {
      ...(filters.actor ? { actorUserId: filters.actor } : {}),
      ...(filters.action
        ? { action: { startsWith: filters.action } }
        : { NOT: { action: { startsWith: 'admin.read.' } } }),
      ...(filters.targetType ? { targetType: filters.targetType } : {}),
      ...(filters.target ? { targetId: filters.target } : {}),
      ...(filters.businessId ? { restaurantId: filters.businessId } : {}),
      ...(filters.from || filters.to
        ? {
            createdAt: {
              ...(filters.from ? { gte: filters.from } : {}),
              ...(filters.to ? { lt: filters.to } : {}),
            },
          }
        : {}),
    };
  }

  /**
   * Platform audit, newest first, cursor-paged (pa15). Admin reads
   * (`admin.read.*`) are hidden unless the action filter asks for them.
   */
  async listPlatformAudit(
    filters: PlatformAuditFilters,
    cursor: string | undefined,
    limit = 50,
  ) {
    const take = Math.min(Math.max(limit, 1), MAX_PAGE_LIMIT);
    const rows = await this.prisma.platformAuditLog.findMany({
      where: this.platformAuditWhere(filters),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, take);
    const labels = await this.labelsFor(page);
    return {
      data: page.map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        actorUserId: r.actorUserId,
        actorLabel: r.actorUserId
          ? (labels.actors.get(r.actorUserId) ?? null)
          : null,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        restaurantId: r.restaurantId,
        businessName: r.restaurantId
          ? (labels.businesses.get(r.restaurantId) ?? null)
          : null,
        reason: r.reason,
        before: asJsonRecord(r.before),
        after: asJsonRecord(r.after),
        impersonationSessionId: r.impersonationSessionId,
        ip: r.ip,
      })),
      nextCursor: rows.length > take ? page[page.length - 1].id : null,
    };
  }

  private async labelsFor(
    rows: Array<{ actorUserId: string | null; restaurantId: string | null }>,
  ) {
    const actorIds = [
      ...new Set(rows.map((r) => r.actorUserId).filter(Boolean)),
    ] as string[];
    const businessIds = [
      ...new Set(rows.map((r) => r.restaurantId).filter(Boolean)),
    ] as string[];
    const [users, businesses] = await Promise.all([
      actorIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: actorIds } },
            select: { id: true, name: true, email: true },
          })
        : Promise.resolve([]),
      businessIds.length
        ? this.prisma.restaurant.findMany({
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
      where: this.platformAuditWhere(filters),
      orderBy: { id: 'asc' },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const labels = await this.labelsFor(rows);
    return {
      rows: rows.map((r) => [
        r.createdAt.toISOString(),
        r.actorUserId
          ? (labels.actors.get(r.actorUserId) ?? r.actorUserId)
          : 'System',
        r.action,
        r.targetType,
        r.targetId ?? '',
        r.restaurantId ? (labels.businesses.get(r.restaurantId) ?? '') : '',
        r.reason ?? '',
        r.before ? JSON.stringify(r.before) : '',
        r.after ? JSON.stringify(r.after) : '',
        r.ip ?? '',
      ]),
      next: rows.length === take ? rows[rows.length - 1].id : null,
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
      if (v === undefined || v === null || v === '') continue;
      // Free-text search can be an email or phone: record that one was used.
      if (k === 'search') {
        after.hasSearch = true;
        continue;
      }
      after[k] =
        v instanceof Date
          ? v.toISOString()
          : typeof v === 'boolean' || typeof v === 'number'
            ? v
            : String(v as string).slice(0, 80);
    }
    return this.audit(this.prisma, ctx, {
      action: `admin.export.${what}`,
      targetType: 'platform_settings',
      targetId: what,
      after,
    });
  }

  // ── Plan versions (D22, BE-PA-26) ──────────────────────────────────────

  /** Live (trialing/active/past due/on hold) or scheduled subscribers. */
  private async planSubscriberCount(planId: string): Promise<number> {
    const [live, scheduled] = await Promise.all([
      this.prisma.subscription.count({
        where: { planId, status: { in: [...LIVE_STATUSES] } },
      }),
      this.prisma.subscription.count({
        where: { pendingPlanId: planId, status: { in: [...LIVE_STATUSES] } },
      }),
    ]);
    return live + scheduled;
  }

  /**
   * A Dodo product id must exist at Dodo and not belong to another plan
   * (`PLAN_PRODUCT_INVALID`). Provider errors propagate as
   * `BILLING_PROVIDER_ERROR`: nothing is saved.
   */
  private async validateDodoProduct(
    productId: string,
    expected: { priceMonthly: number; currency: string },
    exceptPlanId?: string,
  ): Promise<void> {
    const taken = await this.prisma.subscriptionPlan.findFirst({
      where: {
        dodoProductId: productId,
        ...(exceptPlanId ? { id: { not: exceptPlanId } } : {}),
      },
      select: { slug: true },
    });
    if (taken) {
      throw new BadRequestException({
        code: 'PLAN_PRODUCT_INVALID',
        message: `That Dodo product is already used by the plan '${taken.slug}'.`,
        details: { field: 'dodoProductId' },
      });
    }
    let info: Awaited<ReturnType<BillingGateway['describeProduct']>>;
    try {
      info = await this.gateway.describeProduct(productId);
    } catch {
      throw new BadGatewayException({
        code: 'BILLING_PROVIDER_ERROR',
        message:
          "Dodo couldn't be reached to check the product. Nothing was saved.",
      });
    }
    if (!info) {
      throw new BadRequestException({
        code: 'PLAN_PRODUCT_INVALID',
        message:
          "Dodo has no product with that id. Check it in Dodo's dashboard.",
        details: { field: 'dodoProductId' },
      });
    }
    // What Dodo charges must be what the plan shows: a recurring product, in
    // the plan's currency, at the plan's monthly price (paise).
    const want = Math.round(expected.priceMonthly * 100);
    const mismatch = !info.recurring
      ? 'recurring'
      : info.currency &&
          info.currency.toUpperCase() !== expected.currency.toUpperCase()
        ? 'currency'
        : info.pricePaise !== null && info.pricePaise !== want
          ? 'price'
          : null;
    if (mismatch) {
      throw new BadRequestException({
        code: 'PLAN_PRODUCT_INVALID',
        message:
          mismatch === 'recurring'
            ? 'That Dodo product is not a subscription product.'
            : mismatch === 'currency'
              ? `That Dodo product is priced in ${info.currency}, not ${expected.currency}.`
              : `That Dodo product charges ${(info.pricePaise! / 100).toFixed(2)} a month, not ${(want / 100).toFixed(2)}. Make them match.`,
        details: { field: 'dodoProductId', mismatch },
      });
    }
  }

  /**
   * A new version of a plan with subscribers (D22): a new row with a new
   * slug (`<base>-v<n>`), its own Dodo product, the changed price/limits,
   * `supersedesPlanId` set. It takes over the public listing (the old
   * version turns private) while existing subscribers stay on the old
   * version until an admin moves them with change-plan. Step-up is checked
   * by the controller.
   */
  async createPlanVersion(
    id: string,
    dto: {
      priceMonthly?: number;
      dodoProductId: string;
      maxTeamMembers?: number;
      maxOrdersPerMonth?: number;
      displayName?: string;
      reason: string;
    },
    ctx: AdminContext,
  ) {
    const current = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
    });
    if (!current) throw new NotFoundException(`Plan with ID ${id} not found`);
    if (current.slug === 'free') {
      throw new ConflictException({
        code: 'PLAN_PROTECTED',
        message: 'The Free plan has no versions.',
      });
    }
    await this.validateDodoProduct(dto.dodoProductId, {
      priceMonthly: dto.priceMonthly ?? Number(current.priceMonthly),
      currency: current.currency,
    });

    const baseSlug = current.slug.replace(/-v\d+$/, '');
    const baseName = current.name.replace(/_V\d+$/, '');
    const latest = await this.prisma.subscriptionPlan.findFirst({
      where: {
        OR: [{ slug: baseSlug }, { slug: { startsWith: `${baseSlug}-v` } }],
      },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = Math.max(latest?.version ?? 1, current.version) + 1;

    const created = await this.prisma.$transaction(async (tx) => {
      const plan = await tx.subscriptionPlan.create({
        data: {
          name: `${baseName}_V${version}`,
          slug: `${baseSlug}-v${version}`,
          displayName: dto.displayName ?? current.displayName,
          description: current.description,
          priceMonthly: dto.priceMonthly ?? current.priceMonthly,
          // Yearly is hidden at launch (D10); the value carries over.
          priceYearly: current.priceYearly,
          currency: current.currency,
          maxLocations: current.maxLocations,
          maxTeamMembers: dto.maxTeamMembers ?? current.maxTeamMembers,
          maxOrdersPerMonth: dto.maxOrdersPerMonth ?? current.maxOrdersPerMonth,
          features: current.features as Prisma.InputJsonValue,
          dodoProductId: dto.dodoProductId,
          isPublic: current.isPublic,
          sortOrder: current.sortOrder,
          status: 'active',
          version,
          supersedesPlanId: current.id,
        },
      });
      if (current.isPublic) {
        await tx.subscriptionPlan.update({
          where: { id: current.id },
          data: { isPublic: false },
        });
      }
      await this.audit(tx, ctx, {
        action: 'admin.plan.version_create',
        targetType: 'plan',
        targetId: plan.id,
        reason: dto.reason,
        before: {
          planId: current.id,
          slug: current.slug,
          priceMonthly: current.priceMonthly.toFixed(2),
          dodoProductId: current.dodoProductId ?? null,
          maxTeamMembers: current.maxTeamMembers,
          maxOrdersPerMonth: current.maxOrdersPerMonth,
        },
        after: {
          slug: plan.slug,
          version,
          priceMonthly: plan.priceMonthly.toFixed(2),
          dodoProductId: plan.dodoProductId ?? null,
          maxTeamMembers: plan.maxTeamMembers,
          maxOrdersPerMonth: plan.maxOrdersPerMonth,
        },
      });
      return plan;
    });
    this.logger.log(
      `Plan ${current.slug} → new version ${created.slug} by ${ctx.adminId}`,
    );
    return this.getPlanDetail(created.id);
  }

  // ── Helpers ────────────────────────────────────────────────────────────

  /** Live plan and billing status per business, for list rows. */
  private async livePlansFor(
    businessIds: string[],
  ): Promise<
    Map<string, { plan: string; slug: string; status: string; source: string }>
  > {
    if (businessIds.length === 0) return new Map();
    const rows = await this.prisma.subscription.findMany({
      where: {
        restaurantId: { in: businessIds },
        status: { in: [...LIVE_STATUSES] },
      },
      select: {
        restaurantId: true,
        status: true,
        source: true,
        cancelAtPeriodEnd: true,
        plan: { select: { slug: true, displayName: true } },
      },
    });
    return new Map(
      rows.map((r) => [
        r.restaurantId,
        {
          plan: r.plan.displayName,
          slug: r.plan.slug,
          status: r.cancelAtPeriodEnd ? 'cancel_scheduled' : r.status,
          source: r.source,
        },
      ]),
    );
  }
}
