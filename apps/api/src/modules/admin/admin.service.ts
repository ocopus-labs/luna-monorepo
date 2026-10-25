import {
  BadGatewayException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NON_MONEY_PAYMENT_METHODS, RETENTION } from '@ocopus/domain';
import { emitMemberChanged } from 'src/lib/events/member.events';
import { withoutSecrets } from 'src/lib/common/utils/business-settings.util';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { AuthConfig } from 'src/lib/auth/auth.config';
import {
  billingConfig,
  LIVE_STATUSES,
  openBillingField,
  mrrAt,
  mrrOfRow,
  replayLedger,
  writePlatformAudit,
  type LedgerEvent,
  type AuditRecord,
  type PlatformAuditEntry,
  type PlatformAuditTx,
  GATEWAY_BILLED_WHERE,
  gatewaySubscriptionIdOf,
  hasGatewaySubscription,
  isDodoRow,
  isGatewayBilled,
  isRazorpayRow,
} from 'src/lib/billing';
import {
  BILLING_GATEWAY,
  BillingNoticeService,
  BillingWebhookService,
  SubscriptionService,
  type BillingGateway,
} from 'src/modules/subscription';
import { decryptField } from 'src/lib/crypto/field-encryption';
import { PrismaService } from 'src/modules/prisma';
import { countCatalogItems } from 'src/modules/catalog';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { invalidateBusinessAccess, invalidateUserAccess } from 'src/lib/common';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import { Prisma } from '@prisma/client';
import { maskEmail, maskPhone } from 'src/lib/common/utils/pii-mask';
import { AdminMetricsService } from './admin-metrics.service';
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
import type {
  AdminBusinessListQueryDto,
  AdminBusinessTabQueryDto,
  AdminSubscriptionListQueryDto,
  AdminUserListQueryDto,
  AdminWebhookListQueryDto,
  PlatformAuditListQueryDto,
} from './dto/admin-list-queries.dto';
import {
  column,
  flag,
  istDateRange,
  nullsLast,
  offsetPage,
  offsetResult,
  searchText,
  snapshotAt,
  sortOrderBy,
  type OffsetResult,
} from 'src/lib/admin-list';
import { PRODUCT_NAME } from 'src/lib/branding/brand';

const MAX_PAGE_LIMIT = 100;

/** Sort allowlists → Prisma `orderBy` (the DTOs reject anything else). */
const BUSINESS_SORT = {
  createdAt: column('createdAt'),
  updatedAt: column('updatedAt'),
  name: column('name'),
  status: column('status'),
  type: column('type'),
} as const;
const USER_SORT = {
  createdAt: column('createdAt'),
  updatedAt: column('updatedAt'),
  name: nullsLast('name'),
  email: column('email'),
} as const;
const SUBSCRIPTION_SORT = {
  createdAt: column('createdAt'),
  updatedAt: column('updatedAt'),
  currentPeriodEnd: nullsLast('currentPeriodEnd'),
} as const;
const WEBHOOK_SORT = {
  createdAt: column('createdAt'),
  processedAt: nullsLast('processedAt'),
  attempts: column('attempts'),
} as const;

/** Search that looks like a row id is matched exactly as well. */
const LOOKS_LIKE_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Reconcile finding fields, as the attention list says them. */
const DRIFT_LABEL: Record<string, string> = {
  status: 'status',
  plan: 'plan',
  amount: 'amount',
  cancel_at_period_end: 'cancel at period end',
  period_end: 'renewal date',
  scheduled_change: 'scheduled change',
  ledger_mrr: 'MRR ledger',
  missing_at_dodo: 'not found at Dodo',
};

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** pa02 filters (the list DTO without paging and sort). */
export type BusinessListFilters = Omit<
  AdminBusinessListQueryDto,
  'page' | 'limit' | 'asOf' | 'sortBy' | 'sortOrder'
>;

/** pa15 filters: `from`/`to` are IST days. */
export type PlatformAuditFilters = Omit<
  PlatformAuditListQueryDto,
  'cursor' | 'limit' | 'sortOrder'
>;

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

/** pa04 filters. */
export type UserListFilters = Omit<
  AdminUserListQueryDto,
  'page' | 'limit' | 'asOf' | 'sortBy' | 'sortOrder'
>;

/** pa06 filters. */
export type SubscriptionListFilters = Omit<
  AdminSubscriptionListQueryDto,
  'page' | 'limit' | 'asOf' | 'sortBy' | 'sortOrder'
>;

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
  // Pricing v3: devices are a limit like seats and bills (D22).
  'maxDevices',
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

/** pa13 filters. */
export type WebhookEventFilters = Omit<
  AdminWebhookListQueryDto,
  'page' | 'limit' | 'asOf' | 'sortBy' | 'sortOrder'
>;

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
    private readonly metrics: AdminMetricsService,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  /** An admin read of tenant data: one row per page view (§8). */
  private auditRead(ctx: AdminContext, thing: string, businessId: string) {
    return this.audit(this.prisma, ctx, {
      action: `admin.read.${thing}`,
      targetType: 'business',
      targetId: businessId,
      businessId,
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
      AND: [this.businessWhere(q), { createdAt: { lte: asOf } }],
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

    const plans = await this.livePlansFor(data.map((b) => b.id));
    return offsetResult(
      // Platform staff don't need the tenants' gateway secrets either.
      data.map((b) => ({
        ...withoutSecrets(b),
        billing: plans.get(b.id) ?? {
          plan: 'Free',
          slug: 'free',
          status: 'active',
          source: 'free',
        },
      })),
      total,
      p,
      asOf,
    );
  }

  /**
   * pa02 filters: status (incl. deleted), type, plan, billing status, created
   * in an IST date range, and search over name, slug, owner email or the id.
   */
  private businessWhere(
    filters: BusinessListFilters,
  ): Prisma.BusinessWhereInput {
    const where: Prisma.BusinessWhereInput = {};
    if (filters.status) where.status = filters.status;
    if (filters.type) where.type = filters.type;
    const created = istDateRange(filters.from, filters.to);
    if (created) where.createdAt = created;
    const search = searchText(filters.search);
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { slug: { contains: search, mode: 'insensitive' } },
        { owner: { email: { contains: search, mode: 'insensitive' } } },
        ...(LOOKS_LIKE_ID.test(search) ? [{ id: search }] : []),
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
    const business = await this.prisma.business.findUnique({
      where: { id },
      select: {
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
      },
    });

    if (!business) {
      return null;
    }

    const [recentOrders, revenue, menuItems] = await Promise.all([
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

    await this.audit(this.prisma, ctx, {
      action: 'admin.read.business',
      targetType: 'business',
      targetId: id,
      businessId: id,
    });

    const live = business.subscriptions.find((s) =>
      (LIVE_STATUSES as readonly string[]).includes(s.status),
    );
    return {
      ...business,
      _count: { ...business._count, menuItems },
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
        // Gateway-billed (Dodo or Razorpay); the field name stays for the
        // admin contract until the drawer shows the gateway (WEB-RZP-10).
        hasDodoSubscription: hasGatewaySubscription(sub),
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
      // FOR UPDATE: the offboarding erase holds this row lock, so a restore
      // can't land on top of it.
      await tx.$queryRaw`SELECT "id" FROM "businesses" WHERE "id" = ${id} FOR UPDATE`;
      const previous = await tx.business.findUnique({
        where: { id },
        select: { status: true, piiErasedAt: true, closingPurgeAfter: true },
      });
      if (!previous) throw new NotFoundException('Business not found');
      // Compliance PR-3: an offboarded business's guest data is gone; it
      // can't come back. Leaving `deleted` ends the closing period; entering
      // it starts one, as an admin closure.
      if (previous.piiErasedAt && status !== 'deleted') {
        throw new ConflictException({
          code: 'BUSINESS_CLOSING_ENDED',
          message:
            'This business was offboarded and its guest data erased; it cannot be restored.',
        });
      }
      const closing =
        status === 'deleted'
          ? previous.status === 'deleted' && previous.closingPurgeAfter
            ? {}
            : closingColumns(ctx.adminId, new Date())
          : {
              closingRequestedAt: null,
              closingRequestedBy: null,
              closingSource: null,
              closingPurgeAfter: null,
            };
      const business = await tx.business.update({
        where: { id },
        data: { status, ...closing },
      });

      await tx.auditLog.create({
        data: {
          userId: ctx.adminId,
          action: 'business.status_update',
          resource: 'business',
          resourceId: id,
          businessId: id,
          details: { status, previousStatus: previous.status },
          ipAddress: ctx.ipAddress || null,
          userAgent: ctx.userAgent || null,
        },
      });
      await this.audit(tx, ctx, {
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
      const current = await tx.business.findUnique({
        where: { id },
        select: { address: true, contact: true },
      });
      if (!current) throw new NotFoundException('Business not found');
      const asObject = (v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? (v as Record<string, unknown>)
          : {};
      const data: Prisma.BusinessUpdateInput = {};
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
      const updated = await tx.business.update({ where: { id }, data });
      await tx.auditLog.create({
        data: {
          businessId: id,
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
        businessId: id,
        after: { updatedFields: fields },
      });
      return updated;
    });

    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);
    this.logger.log(`Admin ${ctx.adminId} updated business ${id}`);
    return withoutSecrets(business);
  }

  async adminDeleteBusiness(id: string, ctx: AdminContext): Promise<void> {
    const business = await this.prisma.business.findUnique({
      where: { id },
      select: { status: true, closingPurgeAfter: true },
    });

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    await this.prisma.$transaction(async (tx) => {
      // Compliance PR-3: an admin closure starts the same closing period as
      // an owner's (exports open), but only an admin can cancel it.
      await tx.business.update({
        where: { id },
        data: {
          status: 'deleted',
          ...(business.status === 'deleted' && business.closingPurgeAfter
            ? {}
            : closingColumns(ctx.adminId, new Date())),
        },
      });
      await tx.auditLog.create({
        data: {
          businessId: id,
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
        businessId: id,
        before: { status: business.status },
        after: { status: 'deleted' },
      });
    });
    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);

    this.logger.log(`Admin ${ctx.adminId} deleted business ${id}`);
  }

  /** pa04: newest first by default; same paging contract as pa02. */
  async listAllUsers(
    q: AdminUserListQueryDto = {},
  ): Promise<OffsetResult<any>> {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);
    const where: Prisma.UserWhereInput = {
      AND: [this.userWhere(q), { createdAt: { lte: asOf } }],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      USER_SORT,
      'createdAt',
    ) as Prisma.UserOrderByWithRelationInput[];

    const [data, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip: p.skip,
        take: p.limit,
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

    return offsetResult(data, total, p, asOf);
  }

  /**
   * pa04 filters: role, banned, 2FA, verified, signed up in an IST range,
   * search. `banned`, `twoFactorEnabled` and `role` are nullable: "not" means
   * false or unset (SQL `<> true` alone would drop the NULL rows).
   */
  private userWhere(filters: UserListFilters): Prisma.UserWhereInput {
    const and: Prisma.UserWhereInput[] = [];
    const banned = flag(filters.banned);
    if (banned === true) and.push({ banned: true });
    if (banned === false)
      and.push({ OR: [{ banned: false }, { banned: null }] });
    const twoFactor = flag(filters.twoFactor);
    if (twoFactor === true) and.push({ twoFactorEnabled: true });
    if (twoFactor === false) {
      and.push({
        OR: [{ twoFactorEnabled: false }, { twoFactorEnabled: null }],
      });
    }
    const verified = flag(filters.emailVerified);
    if (verified !== undefined) and.push({ emailVerified: verified });
    const created = istDateRange(filters.from, filters.to);
    if (created) and.push({ createdAt: created });
    const search = searchText(filters.search);
    if (search) {
      and.push({
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          ...(LOOKS_LIKE_ID.test(search) ? [{ id: search }] : []),
        ],
      });
    }
    if (filters.role === 'super_admin') and.push({ role: 'super_admin' });
    if (filters.role === 'user') {
      and.push({ OR: [{ role: { not: 'super_admin' } }, { role: null }] });
    }
    return and.length ? { AND: and } : {};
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
        anonymizedAt: true,
        deletionFailedAt: true,
        deletionFailure: true,
        createdAt: true,
        updatedAt: true,
        accounts: { select: { providerId: true } },
        businessUsers: {
          select: {
            role: true,
            status: true,
            business: {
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
            logo: true,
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
          source: GATEWAY_BILLED_WHERE,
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
      // `business`, plus the deprecated wire name `restaurant` until FND-3
      // (AdminUserMembershipDto)
      businessUsers: user.businessUsers.map(({ business, ...m }) => ({
        ...m,
        business,
        restaurant: business,
      })),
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
      data: data.map(({ business, ...log }) => ({
        ...log,
        restaurantId: log.businessId,
        business,
        restaurant: business,
      })),
      total,
      page,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    };
  }

  // ==================== SUBSCRIPTIONS (pa06/pa07, read-only) ====================

  static readonly SUBSCRIPTION_ROW_INCLUDE = {
    business: { select: { id: true, name: true, type: true } },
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
      businessId: sub.businessId,
      businessName: sub.business?.name ?? null,
      businessType: sub.business?.type ?? null,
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
    q: AdminSubscriptionListQueryDto = {},
  ): Promise<OffsetResult<ReturnType<typeof AdminService.toSubscriptionRow>>> {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);
    const where: Prisma.SubscriptionWhereInput = {
      AND: [this.subscriptionWhere(q), { createdAt: { lte: asOf } }],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      SUBSCRIPTION_SORT,
      'createdAt',
    ) as Prisma.SubscriptionOrderByWithRelationInput[];

    const [rows, total] = await Promise.all([
      this.prisma.subscription.findMany({
        where,
        skip: p.skip,
        take: p.limit,
        orderBy,
        include: AdminService.SUBSCRIPTION_ROW_INCLUDE,
      }),
      this.prisma.subscription.count({ where }),
    ]);

    return offsetResult(
      rows.map((r) => AdminService.toSubscriptionRow(r)),
      total,
      p,
      asOf,
    );
  }

  /**
   * pa06 filters. Search matches the business name, the payer's email (the
   * row still shows it masked), or an exact business / subscription / Dodo id.
   */
  private subscriptionWhere(
    filters: SubscriptionListFilters,
  ): Prisma.SubscriptionWhereInput {
    const search = searchText(filters.search);
    const created = istDateRange(filters.from, filters.to);
    return {
      status: filters.status ? filters.status : { in: [...LIVE_STATUSES] },
      ...(filters.planId ? { planId: filters.planId } : {}),
      ...(filters.source ? { source: filters.source } : {}),
      ...(filters.businessId ? { businessId: filters.businessId } : {}),
      ...(created ? { createdAt: created } : {}),
      ...(search
        ? {
            OR: [
              {
                business: {
                  name: { contains: search, mode: 'insensitive' },
                },
              },
              {
                billingUser: {
                  email: { contains: search, mode: 'insensitive' },
                },
              },
              ...(LOOKS_LIKE_ID.test(search)
                ? [
                    { id: search },
                    { businessId: search },
                    { dodoSubscriptionId: search },
                  ]
                : []),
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
      gatewaySubscriptionIdOf(sub)
        ? this.prisma.webhookEvent.findMany({
            where: { gatewaySubscriptionId: gatewaySubscriptionIdOf(sub) },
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
            ...(sub.businessId
              ? [
                  {
                    businessId: sub.businessId,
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
      businessId: sub.businessId,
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
        business: {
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
      businessName: log.business?.name || null,
      timestamp: log.createdAt,
      details: log.details,
    }));
  }

  private formatActivityDescription(log: any): string {
    const userName = log.user?.name || log.user?.email || 'System';
    const businessName = log.business?.name || '';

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

  /**
   * pa13: newest first by default. Search is an exact event id, row id or
   * Dodo subscription id (the indexed lookups support desk needs).
   */
  async getWebhookEvents(
    q: AdminWebhookListQueryDto = {},
  ): Promise<OffsetResult<any> & { needsAttention: number }> {
    const p = offsetPage(q.page, q.limit, 50);
    const asOf = snapshotAt(q.asOf);
    const created = istDateRange(q.from, q.to);
    const search = searchText(q.search);

    const where: Prisma.WebhookEventWhereInput = {
      AND: [
        {
          ...(q.provider ? { provider: q.provider } : {}),
          ...(q.status ? { status: q.status } : {}),
          ...(q.businessId ? { businessId: q.businessId } : {}),
          ...(q.eventType
            ? { eventType: { contains: q.eventType, mode: 'insensitive' } }
            : {}),
          ...(created ? { createdAt: created } : {}),
          ...(search
            ? {
                OR: [
                  { eventId: search },
                  { id: search },
                  { dodoSubscriptionId: search },
                ],
              }
            : {}),
        },
        { createdAt: { lte: asOf } },
      ],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      WEBHOOK_SORT,
      'createdAt',
    ) as Prisma.WebhookEventOrderByWithRelationInput[];

    const [rows, total, attention] = await Promise.all([
      this.prisma.webhookEvent.findMany({
        where,
        skip: p.skip,
        take: p.limit,
        orderBy,
        select: {
          id: true,
          provider: true,
          eventType: true,
          eventId: true,
          status: true,
          attempts: true,
          processedAt: true,
          errorMessage: true,
          businessId: true,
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
    const names = await this.businessNames(rows.map((r) => r.businessId));

    return {
      ...offsetResult(
        rows.map((r) => ({
          ...r,
          // deprecated wire name until FND-3 (AdminWebhookRowDto)
          restaurantId: r.businessId,
          businessName: r.businessId ? (names.get(r.businessId) ?? null) : null,
        })),
        total,
        p,
        asOf,
      ),
      needsAttention: attention,
    };
  }

  private async businessNames(ids: Array<string | null>) {
    const unique = [...new Set(ids.filter(Boolean))] as string[];
    if (unique.length === 0) return new Map<string, string>();
    const rows = await this.prisma.business.findMany({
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
      (event.gatewaySubscriptionId ?? event.dodoSubscriptionId)
        ? this.prisma.subscription.findFirst({
            where: {
              OR: [
                {
                  dodoSubscriptionId:
                    event.gatewaySubscriptionId ?? event.dodoSubscriptionId,
                },
                {
                  razorpaySubscriptionId:
                    event.gatewaySubscriptionId ?? event.dodoSubscriptionId,
                },
              ],
            },
            select: {
              id: true,
              status: true,
              source: true,
              businessId: true,
              plan: { select: { slug: true, displayName: true } },
            },
          })
        : Promise.resolve(null),
      this.businessNames([event.businessId]),
    ]);
    return {
      ...event,
      // deprecated wire name until FND-3 (AdminWebhookDetailDto)
      restaurantId: event.businessId,
      payload: redactWebhookPayload(event.payload),
      businessName: event.businessId
        ? (names.get(event.businessId) ?? null)
        : null,
      // deprecated wire name until FND-3 (AdminWebhookSubscriptionRefDto)
      subscription: subscription
        ? { ...subscription, restaurantId: subscription.businessId }
        : null,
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
      select: { id: true, status: true, eventType: true, businessId: true },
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
      businessId: event.businessId,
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
      // Their devices stop getting business alerts at once (the push fan-out
      // also refuses banned users); an unbanned user's apps register again.
      await tx.pushSubscription.deleteMany({ where: { userId } });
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
          const previous = await tx.business.findUnique({
            where: { id: businessId },
            select: { status: true },
          });
          if (!previous) throw new NotFoundException('Business not found');
          await tx.business.update({
            where: { id: businessId },
            data: { status },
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
          await this.audit(tx, ctx, {
            action: `admin.business.bulk_${dto.action}`,
            targetType: 'business',
            targetId: businessId,
            businessId,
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

    this.assertYearlyPrice(dto.priceMonthly, dto.priceYearly);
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
          maxTeamMembers: dto.maxTeamMembers,
          maxOrdersPerMonth: dto.maxOrdersPerMonth,
          maxDevices: dto.maxDevices ?? -1,
          campaignEmailsPerPeriod: dto.campaignEmailsPerPeriod ?? 0,
          includedCreditsPaise: dto.includedCreditsPaise ?? 0,
          aiMessagesPerPeriod: dto.aiMessagesPerPeriod ?? 0,
          aiTrialMessages: dto.aiTrialMessages ?? 0,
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
          maxDevices: created.maxDevices,
          campaignEmailsPerPeriod: created.campaignEmailsPerPeriod,
          includedCreditsPaise: created.includedCreditsPaise,
          aiMessagesPerPeriod: created.aiMessagesPerPeriod,
          aiTrialMessages: created.aiTrialMessages,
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
    if (changed.includes('priceYearly') || changed.includes('priceMonthly')) {
      this.assertYearlyPrice(
        dto.priceMonthly ?? Number(existing.priceMonthly),
        dto.priceYearly !== undefined
          ? dto.priceYearly
          : existing.priceYearly == null
            ? null
            : Number(existing.priceYearly),
      );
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
          ...(dto.maxDevices !== undefined && {
            maxDevices: dto.maxDevices,
          }),
          ...(dto.campaignEmailsPerPeriod !== undefined && {
            campaignEmailsPerPeriod: dto.campaignEmailsPerPeriod,
          }),
          ...(dto.includedCreditsPaise !== undefined && {
            includedCreditsPaise: dto.includedCreditsPaise,
          }),
          ...(dto.maxTeamMembers !== undefined && {
            maxTeamMembers: dto.maxTeamMembers,
          }),
          ...(dto.maxOrdersPerMonth !== undefined && {
            maxOrdersPerMonth: dto.maxOrdersPerMonth,
          }),
          ...(dto.aiMessagesPerPeriod !== undefined && {
            aiMessagesPerPeriod: dto.aiMessagesPerPeriod,
          }),
          ...(dto.aiTrialMessages !== undefined && {
            aiTrialMessages: dto.aiTrialMessages,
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
          maxDevices: existing.maxDevices,
          campaignEmailsPerPeriod: existing.campaignEmailsPerPeriod,
          includedCreditsPaise: existing.includedCreditsPaise,
          aiMessagesPerPeriod: existing.aiMessagesPerPeriod,
          aiTrialMessages: existing.aiTrialMessages,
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
          maxDevices: updated.maxDevices,
          campaignEmailsPerPeriod: updated.campaignEmailsPerPeriod,
          includedCreditsPaise: updated.includedCreditsPaise,
          aiMessagesPerPeriod: updated.aiMessagesPerPeriod,
          aiTrialMessages: updated.aiTrialMessages,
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

  // ==================== PLATFORM SETTINGS ====================

  private readonly DEFAULT_SETTINGS: Record<string, string> = {
    'platform.name': PRODUCT_NAME,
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
        source: GATEWAY_BILLED_WHERE,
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
        tx.business.count({ where: { ownerId: userId } }),
        tx.subscription.count({
          where: {
            billingUserId: userId,
            source: GATEWAY_BILLED_WHERE,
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
    const business = await this.prisma.business.findUnique({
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
      where: { businessId, status: { in: [...LIVE_STATUSES] } },
      select: {
        id: true,
        source: true,
        dodoSubscriptionId: true,
        razorpaySubscriptionId: true,
        billingUserId: true,
        cancelAtPeriodEnd: true,
      },
    });
    if (
      isRazorpayRow(live) &&
      live.billingUserId !== newOwnerId &&
      !live.cancelAtPeriodEnd
    ) {
      // An AutoPay mandate can't be cancelled at period end and undone like
      // Dodo's; the deferred cancel is phase C (BE-RZP-12). Never leave the
      // old owner paying for a business they no longer own.
      throw new ConflictException({
        code: 'BILLING_CHANGE_UNAVAILABLE',
        message:
          "This business pays by AutoPay from the current owner's account. Cancel that plan first (support can do it), then transfer.",
        details: { gateway: 'razorpay' },
      });
    }
    const cancelOldPayer =
      isDodoRow(live) &&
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
      await tx.business.update({
        where: { id: businessId },
        data: { ownerId: newOwnerId },
      });

      // Ensure new owner has a BusinessUser record with owner role
      await tx.businessUser.upsert({
        where: {
          businessId_userId: { userId: newOwnerId, businessId },
        },
        create: {
          userId: newOwnerId,
          businessId,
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
          where: { userId: previousOwnerId, businessId },
          // Owner permissions must not survive the demotion; [] is the
          // manager role defaults.
          data: {
            role: 'manager',
            permissions: [],
            roleChangedAt: new Date(),
            previousRole: 'restaurant_owner',
          },
        });
      }

      await tx.auditLog.create({
        data: {
          businessId,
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
        businessId,
        reason: reason ?? null,
        before: { ownerId: previousOwnerId },
        after: { ownerId: newOwnerId, oldPayerCancelScheduled: cancelOldPayer },
      });
    });

    await invalidateBusinessAccess(this.cacheManager, this.prisma, businessId);
    // Both members' roles moved (BE-READ-05): their devices drop the saved
    // copy of this business now instead of on the next reconcile.
    emitMemberChanged(this.events, newOwnerId, businessId);
    if (previousOwnerId && previousOwnerId !== newOwnerId) {
      emitMemberChanged(this.events, previousOwnerId, businessId);
    }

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
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true, slug: true, type: true },
      }),
      this.prisma.subscription.findFirst({
        where: { businessId, status: { in: [...LIVE_STATUSES] } },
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
    if (!isGatewayBilled(live) || !live.cancelAtPeriodEnd) return;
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
    q: AdminBusinessTabQueryDto = {},
  ): Promise<OffsetResult<any>> {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);

    const where: Prisma.OrderWhereInput = {
      businessId,
      deletedAt: null,
      createdAt: { lte: asOf },
      ...(q.status ? { status: q.status } : {}),
    };

    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: p.limit,
        skip: p.skip,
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

    return offsetResult(
      orders.map(({ customerInfo, deliveryAddress, pricing, ...o }) => ({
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
      p,
      asOf,
    );
  }

  async adminGetBusinessPayments(
    businessId: string,
    ctx: AdminContext,
    q: AdminBusinessTabQueryDto = {},
  ): Promise<OffsetResult<any>> {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);

    const where: Prisma.PaymentWhereInput = {
      businessId,
      deletedAt: null,
      createdAt: { lte: asOf },
    };

    const [payments, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: p.limit,
        skip: p.skip,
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

    return offsetResult(payments, total, p, asOf);
  }

  async adminGetBusinessAuditLogs(
    businessId: string,
    ctx: AdminContext,
    q: AdminBusinessTabQueryDto = {},
  ): Promise<OffsetResult<any>> {
    const p = offsetPage(q.page, q.limit, 50);
    const asOf = snapshotAt(q.asOf);

    const where: Prisma.AuditLogWhereInput = {
      businessId,
      createdAt: { lte: asOf },
    };

    const [logs, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: p.limit,
        skip: p.skip,
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    await this.auditRead(ctx, 'audit_logs', businessId);

    return offsetResult(
      logs.map((l) => ({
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
      p,
      asOf,
    );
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
      where: { id: orderId, businessId },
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
      businessId,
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
      // P1/P3 from the ledger (§7), INR bucket, events up to now.
      this.prisma.subscriptionMrrEvent.findMany({
        where: { currency: 'INR', occurredAt: { lte: now } },
        select: {
          id: true,
          businessId: true,
          subscriptionId: true,
          mrrAfterPaise: true,
          occurredAt: true,
          createdAt: true,
          cause: true,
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
          businessId: true,
          business: { select: { name: true } },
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
          businessId: true,
          business: { select: { name: true } },
          plan: { select: { displayName: true } },
        },
      }),
      this.prisma.subscription.count({ where: { status: 'past_due' } }),
      this.metrics.activeBusinesses(now),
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
          businessId: true,
        },
      }),
      this.prisma.business.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          name: true,
          logo: true,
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
    const { mrrPaise, payingBusinesses } = mrrAt(
      replayLedger(paying as LedgerEvent[]),
      new Date(now.getTime() + 1),
    );
    const [pastDueRows, onHold, drifts] = await Promise.all([
      this.prisma.subscription.findMany({
        where: { status: 'past_due', currency: 'INR' },
        select: {
          status: true,
          source: true,
          recurringAmountPaise: true,
          billingInterval: true,
        },
      }),
      this.prisma.subscription.count({ where: { status: 'on_hold' } }),
      this.prisma.billingDrift.findMany({
        where: { resolvedAt: null },
        orderBy: { lastSeenAt: 'desc' },
        take: 10,
        select: {
          id: true,
          field: true,
          lastSeenAt: true,
          businessId: true,
          subscriptionId: true,
        },
      }),
    ]);
    const atRiskMrrPaise = pastDueRows.reduce((sum, r) => sum + mrrOfRow(r), 0);
    const names = await this.businessNames([
      ...attentionWebhooks.map((w) => w.businessId),
      ...drifts.map((d) => d.businessId),
    ]);
    const attention = [
      ...onHoldRows.map((r) => ({
        kind: 'on_hold',
        id: `sub:${r.id}`,
        label: `${r.plan.displayName} on hold`,
        businessId: r.businessId,
        businessName: r.business?.name ?? null,
        at: r.updatedAt,
        targetId: r.id,
      })),
      ...pastDueEnding.map((r) => ({
        kind: 'past_due_ending',
        id: `sub:${r.id}`,
        label: `${r.plan.displayName} payment grace ends`,
        businessId: r.businessId,
        businessName: r.business?.name ?? null,
        at: r.pastDueEndsAt,
        targetId: r.id,
      })),
      ...attentionWebhooks.map((w) => ({
        kind: 'webhook',
        id: `wh:${w.id}`,
        label: `${w.eventType} ${w.status === 'failed' ? 'failed' : 'needs attention'}`,
        businessId: w.businessId,
        businessName: w.businessId ? (names.get(w.businessId) ?? null) : null,
        at: w.createdAt,
        targetId: w.id,
      })),
      ...drifts.map((d) => ({
        kind: 'billing_drift',
        id: `drift:${d.id}`,
        label: `Dodo disagrees: ${DRIFT_LABEL[d.field] ?? d.field}`,
        businessId: d.businessId,
        businessName: d.businessId ? (names.get(d.businessId) ?? null) : null,
        at: d.lastSeenAt,
        targetId: d.subscriptionId ?? d.id,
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
    const rows = await this.prisma.business.findMany({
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
      businessId?: string;
    },
    cursor: string | null,
    take: number,
  ) {
    const where: Prisma.AuditLogWhereInput = {
      ...(filters.userId ? { userId: filters.userId } : {}),
      ...(filters.resource ? { resource: filters.resource } : {}),
      ...(filters.action ? { action: filters.action } : {}),
      ...(filters.businessId ? { businessId: filters.businessId } : {}),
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
      next: rows.length === take ? rows[rows.length - 1].id : null,
    };
  }

  // ── Platform audit (pa15) ──────────────────────────────────────────────

  private platformAuditWhere(
    filters: PlatformAuditFilters,
  ): Prisma.PlatformAuditLogWhereInput {
    const created = istDateRange(filters.from, filters.to);
    return {
      ...(filters.actor ? { actorUserId: filters.actor } : {}),
      ...(filters.action
        ? { action: { startsWith: filters.action } }
        : { NOT: { action: { startsWith: 'admin.read.' } } }),
      ...(filters.targetType ? { targetType: filters.targetType } : {}),
      ...(filters.target ? { targetId: filters.target } : {}),
      ...(filters.businessId ? { businessId: filters.businessId } : {}),
      ...(created ? { createdAt: created } : {}),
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
    const where = this.platformAuditWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.platformAuditLog.findMany({
        where,
        orderBy: [{ createdAt: dir }, { id: dir }],
        take: take + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
      this.prisma.platformAuditLog.count({ where }),
    ]);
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
        businessId: r.businessId,
        // deprecated wire name until FND-3
        restaurantId: r.businessId,
        businessName: r.businessId
          ? (labels.businesses.get(r.businessId) ?? null)
          : null,
        reason: r.reason,
        before: asJsonRecord(r.before),
        after: asJsonRecord(r.after),
        impersonationSessionId: r.impersonationSessionId,
        ip: r.ip,
      })),
      nextCursor: rows.length > take ? page[page.length - 1].id : null,
      total,
      asOf: new Date(),
    };
  }

  private async labelsFor(
    rows: Array<{ actorUserId: string | null; businessId: string | null }>,
  ) {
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
        r.businessId ? (labels.businesses.get(r.businessId) ?? '') : '',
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
   * BE-PA-37: the yearly price is display-only until yearly ships (D10), but
   * it must still be sane, so it can't drift into nonsense before then:
   * above zero and at most twelve monthly prices (a yearly plan is a
   * discount, never a surcharge). Free has no yearly price.
   */
  private assertYearlyPrice(
    monthly: number,
    yearly: number | null | undefined,
  ) {
    if (yearly === null || yearly === undefined) return;
    if (!(yearly > 0) || yearly > Math.round(monthly * 12 * 100) / 100) {
      throw new BadRequestException({
        code: 'PLAN_YEARLY_PRICE_INVALID',
        message:
          monthly > 0
            ? `A yearly price must be above zero and at most ${(monthly * 12).toFixed(2)} (twelve months).`
            : 'A plan with no monthly price can’t have a yearly price.',
        details: { field: 'priceYearly' },
      });
    }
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
    // The plan's product is its monthly product (D10): a yearly, quarterly
    // or weekly product (Dodo interval other than one month, or none
    // reported) would bill a different amount than MRR assumes.
    const mismatch = !info.recurring
      ? 'recurring'
      : info.interval !== 'month'
        ? 'interval'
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
            : mismatch === 'interval'
              ? 'That Dodo product doesn’t bill once a month. A plan’s product must bill monthly; yearly isn’t sold yet.'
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
      maxDevices?: number;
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
    // The old yearly price carries over only while it still fits the new
    // monthly price (BE-PA-37); otherwise the version starts without one
    // (yearly isn't sold yet, D10) rather than blocking a field the version
    // form doesn't edit.
    const nextMonthly = dto.priceMonthly ?? Number(current.priceMonthly);
    const oldYearly =
      current.priceYearly == null ? null : Number(current.priceYearly);
    const keepYearly =
      oldYearly !== null &&
      oldYearly > 0 &&
      oldYearly <= Math.round(nextMonthly * 12 * 100) / 100;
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
          priceYearly: keepYearly ? current.priceYearly : null,
          currency: current.currency,
          maxTeamMembers: dto.maxTeamMembers ?? current.maxTeamMembers,
          maxOrdersPerMonth: dto.maxOrdersPerMonth ?? current.maxOrdersPerMonth,
          maxDevices: dto.maxDevices ?? current.maxDevices,
          campaignEmailsPerPeriod: current.campaignEmailsPerPeriod,
          includedCreditsPaise: current.includedCreditsPaise,
          aiMessagesPerPeriod: current.aiMessagesPerPeriod,
          aiTrialMessages: current.aiTrialMessages,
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
          maxDevices: current.maxDevices,
        },
        after: {
          slug: plan.slug,
          version,
          priceMonthly: plan.priceMonthly.toFixed(2),
          dodoProductId: plan.dodoProductId ?? null,
          maxTeamMembers: plan.maxTeamMembers,
          maxOrdersPerMonth: plan.maxOrdersPerMonth,
          maxDevices: plan.maxDevices,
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
        businessId: { in: businessIds },
        status: { in: [...LIVE_STATUSES] },
      },
      select: {
        businessId: true,
        status: true,
        source: true,
        cancelAtPeriodEnd: true,
        plan: { select: { slug: true, displayName: true } },
      },
    });
    return new Map(
      rows.map((r) => [
        r.businessId,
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

/** The closing-period columns an admin closure sets (compliance PR-3). */
function closingColumns(adminId: string, now: Date) {
  return {
    closingRequestedAt: now,
    closingRequestedBy: adminId,
    closingSource: 'admin',
    closingPurgeAfter: new Date(
      now.getTime() + RETENTION.businessClosingDays * 86_400_000,
    ),
  };
}
