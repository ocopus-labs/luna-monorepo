import type { Logger } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { Cache } from 'cache-manager';
import type { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { AuthConfig } from 'src/lib/auth/auth.config';
import {
  LIVE_STATUSES,
  writePlatformAudit,
  type PlatformAuditEntry,
  type PlatformAuditTx,
} from 'src/lib/billing';
import type {
  BillingGateway,
  BillingNoticeService,
  BillingWebhookService,
  SubscriptionService,
} from 'src/modules/subscription';
import type { PrismaService } from 'src/modules/prisma';
import type { AdminMetricsService } from './admin-metrics.service';

/** Largest page an admin list returns. */
export const MAX_PAGE_LIMIT = 100;

/** Search that looks like a row id is matched exactly as well. */
export const LOOKS_LIKE_ID = /^[A-Za-z0-9_-]{8,64}$/;

/*
 * Row ids as the admin collaborators take them. Aliases only (no runtime,
 * no brand yet): they name what an id refers to; CH-14 brands them.
 */
export type UserId = string;
export type BusinessId = string;
export type PlanId = string;
export type SessionId = string;
/** A Dodo product id (`pdt_…`). */
export type DodoProductId = string;

/** Who did an admin action, from where (platform audit, BE-PA-01). */
export interface AdminContext {
  adminId: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/**
 * What the admin collaborators share: the `AdminService` constructor's
 * dependencies, and its logger (log lines keep the `AdminService` context).
 */
export interface AdminDeps {
  prisma: PrismaService;
  cacheManager: Cache;
  betterAuth: BetterAuthService<AuthConfig>;
  subscriptionService: SubscriptionService;
  billingWebhooks: BillingWebhookService;
  notices: BillingNoticeService;
  gateway: BillingGateway;
  metrics: AdminMetricsService;
  events?: EventEmitter2;
  logger: Logger;
}

/** Billing shown for a business with no live subscription. */
export interface LivePlan {
  plan: string;
  slug: string;
  status: string;
  source: string;
}

export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

export function asJsonRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/**
 * One platform audit row (BE-PA-01). Pass the transaction so the row
 * commits with the action; `before`/`after` hold no PII.
 */
export function adminAudit(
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

/** An admin read of tenant data: one row per page view (§8). */
export function auditRead(
  prisma: PrismaService,
  ctx: AdminContext,
  thing: string,
  businessId: string,
) {
  return adminAudit(prisma, ctx, {
    action: `admin.read.${thing}`,
    targetType: 'business',
    targetId: businessId,
    businessId,
  });
}

/** The free-plan billing a business without a live subscription shows. */
export function freePlan(): LivePlan {
  return { plan: 'Free', slug: 'free', status: 'active', source: 'free' };
}

/** Cursor arguments for an id-ordered export batch. */
export function cursorArgs(cursor: string | null): {
  cursor?: { id: string };
  skip?: number;
} {
  return cursor ? { cursor: { id: cursor }, skip: 1 } : {};
}

/** The next cursor of an export batch: only when the batch came back full. */
export function nextCursor(rows: Array<{ id: string }>, take: number) {
  return rows.length === take ? rows[rows.length - 1].id : null;
}

/** Business names by id, for rows that only carry the id. */
export async function businessNames(
  prisma: PrismaService,
  ids: Array<string | null>,
) {
  const unique = [...new Set(ids.filter(Boolean))] as string[];
  if (unique.length === 0) return new Map<string, string>();
  const rows = await prisma.business.findMany({
    where: { id: { in: unique } },
    select: { id: true, name: true },
  });
  return new Map(rows.map((r) => [r.id, r.name] as const));
}

/** Live plan and billing status per business, for list rows. */
export async function livePlansFor(
  prisma: PrismaService,
  businessIds: string[],
): Promise<Map<string, LivePlan>> {
  if (businessIds.length === 0) return new Map();
  const rows = await prisma.subscription.findMany({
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
