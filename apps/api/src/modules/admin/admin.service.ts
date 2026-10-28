import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { AuthConfig } from 'src/lib/auth/auth.config';
import {
  BILLING_GATEWAY,
  BillingNoticeService,
  BillingWebhookService,
  SubscriptionService,
  type BillingGateway,
} from 'src/modules/subscription';
import { PrismaService } from 'src/modules/prisma';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { AdminMetricsService } from './admin-metrics.service';
import type { CreatePlanDto } from './dto/create-plan.dto';
import type { UpdatePlanDto } from './dto/update-plan.dto';
import type { BulkUserActionDto } from './dto/bulk-user-action.dto';
import type { BulkBusinessActionDto } from './dto/bulk-business-action.dto';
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
import type {
  AdminContext,
  AdminDeps,
  BusinessId,
  PlanId,
  SessionId,
  UserId,
} from './admin-shared';
import {
  AdminBusinessesService,
  type BusinessListFilters,
} from './admin-businesses.service';
import { AdminBusinessRecordsService } from './admin-business-records.service';
import { AdminUsersService, type UserListFilters } from './admin-users.service';
import { AdminUserAccessService } from './admin-user-access.service';
import { AdminPlansService } from './admin-plans.service';
import type { PlanVersionInput } from './admin-plan-rules';
import {
  AdminAuditExportService,
  type AuditLogFilters,
  type PlatformAuditFilters,
} from './admin-audit-export.service';
import {
  AdminSubscriptionsService,
  SUBSCRIPTION_ROW_INCLUDE,
  toSubscriptionRow,
  type SubscriptionListFilters,
} from './admin-subscriptions.service';
import { AdminWebhooksService } from './admin-webhooks.service';
import { AdminOverviewService } from './admin-overview.service';
import { AdminPlatformSettingsService } from './admin-platform-settings.service';

// CH-4a: the console's logic lives in the collaborators below; these names
// stay importable from here.
export type { AdminContext, PaginatedResult } from './admin-shared';
export type { BusinessListFilters } from './admin-businesses.service';
export type { UserListFilters } from './admin-users.service';
export type { SubscriptionListFilters } from './admin-subscriptions.service';
export type { PlatformAuditFilters } from './admin-audit-export.service';
export type { WebhookEventFilters } from './admin-webhooks.service';
export { FROZEN_PLAN_FIELDS, changedPlanFields } from './admin-plan-rules';
export {
  maskGstin,
  maskedOrderCustomer,
  redactWebhookPayload,
} from './admin-redaction';

/**
 * The platform console (super admin). A facade: each area is a plain
 * collaborator built here from the same dependencies, so the controller,
 * the specs and the constructor are unchanged (CH-4a).
 */
@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);
  private readonly businesses: AdminBusinessesService;
  private readonly businessRecords: AdminBusinessRecordsService;
  private readonly users: AdminUsersService;
  private readonly userAccess: AdminUserAccessService;
  private readonly plans: AdminPlansService;
  private readonly auditExports: AdminAuditExportService;
  private readonly subscriptions: AdminSubscriptionsService;
  private readonly webhooks: AdminWebhooksService;
  private readonly overview: AdminOverviewService;
  private readonly settings: AdminPlatformSettingsService;

  static readonly SUBSCRIPTION_ROW_INCLUDE = SUBSCRIPTION_ROW_INCLUDE;
  static readonly toSubscriptionRow = toSubscriptionRow;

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
  ) {
    const deps = this.sharedDeps();
    this.businesses = new AdminBusinessesService(deps);
    this.businessRecords = new AdminBusinessRecordsService(deps);
    this.users = new AdminUsersService(deps);
    this.userAccess = new AdminUserAccessService(deps);
    this.plans = new AdminPlansService(deps);
    this.auditExports = new AdminAuditExportService(deps);
    this.subscriptions = new AdminSubscriptionsService(deps);
    this.webhooks = new AdminWebhooksService(deps);
    this.overview = new AdminOverviewService(deps);
    this.settings = new AdminPlatformSettingsService(deps);
  }

  /**
   * The collaborators' dependencies, read through to this service's fields
   * on every use, so a field replaced after construction (as some specs do)
   * is the one they see.
   */
  private sharedDeps(): AdminDeps {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    return {
      get prisma() {
        return self.prisma;
      },
      get cacheManager() {
        return self.cacheManager;
      },
      get betterAuth() {
        return self.betterAuth;
      },
      get subscriptionService() {
        return self.subscriptionService;
      },
      get billingWebhooks() {
        return self.billingWebhooks;
      },
      get notices() {
        return self.notices;
      },
      get gateway() {
        return self.gateway;
      },
      get metrics() {
        return self.metrics;
      },
      get events() {
        return self.events;
      },
      get logger() {
        return self.logger;
      },
    };
  }

  // ── Businesses (pa02/pa03) ─────────────────────────────────────────────

  listAllBusinesses(q: AdminBusinessListQueryDto = {}) {
    return this.businesses.listAllBusinesses(q);
  }

  getBusinessDetails(id: BusinessId, ctx: AdminContext) {
    return this.businesses.getBusinessDetails(id, ctx);
  }

  updateBusinessStatus(
    id: BusinessId,
    status: string,
    ctx: AdminContext,
    reason?: string,
  ) {
    return this.businesses.updateBusinessStatus(id, status, ctx, reason);
  }

  adminUpdateBusiness(
    id: BusinessId,
    dto: AdminUpdateBusinessDto,
    ctx: AdminContext,
  ) {
    return this.businesses.adminUpdateBusiness(id, dto, ctx);
  }

  adminDeleteBusiness(id: BusinessId, ctx: AdminContext) {
    return this.businesses.adminDeleteBusiness(id, ctx);
  }

  bulkBusinessAction(dto: BulkBusinessActionDto, ctx: AdminContext) {
    return this.businesses.bulkBusinessAction(dto, ctx);
  }

  adminGetBusinessOrders(
    businessId: BusinessId,
    ctx: AdminContext,
    q: AdminBusinessTabQueryDto = {},
  ) {
    return this.businessRecords.adminGetBusinessOrders(businessId, ctx, q);
  }

  adminGetBusinessPayments(
    businessId: BusinessId,
    ctx: AdminContext,
    q: AdminBusinessTabQueryDto = {},
  ) {
    return this.businessRecords.adminGetBusinessPayments(businessId, ctx, q);
  }

  adminGetBusinessAuditLogs(
    businessId: BusinessId,
    ctx: AdminContext,
    q: AdminBusinessTabQueryDto = {},
  ) {
    return this.businessRecords.adminGetBusinessAuditLogs(businessId, ctx, q);
  }

  revealOrderCustomer(
    businessId: BusinessId,
    orderId: string,
    reason: string,
    ctx: AdminContext,
  ) {
    return this.businessRecords.revealOrderCustomer(
      businessId,
      orderId,
      reason,
      ctx,
    );
  }

  adminTransferOwnership(
    businessId: BusinessId,
    newOwnerId: UserId,
    ctx: AdminContext,
    reason: string,
  ) {
    return this.users.adminTransferOwnership(
      businessId,
      newOwnerId,
      ctx,
      reason,
    );
  }

  // ── Users (pa04/pa05) ──────────────────────────────────────────────────

  listAllUsers(q: AdminUserListQueryDto = {}) {
    return this.users.listAllUsers(q);
  }

  getUserDetails(id: UserId) {
    return this.users.getUserDetails(id);
  }

  updateUserProfile(
    userId: UserId,
    dto: AdminUpdateUserProfileDto,
    ctx: AdminContext,
  ) {
    return this.users.updateUserProfile(userId, dto, ctx);
  }

  updateUserGlobalRole(
    userId: UserId,
    role: 'user' | 'super_admin',
    ctx: AdminContext,
    reason?: string,
  ) {
    return this.users.updateUserGlobalRole(userId, role, ctx, reason);
  }

  bulkUserAction(dto: BulkUserActionDto, ctx: AdminContext) {
    return this.users.bulkUserAction(dto, ctx);
  }

  adminBanUser(
    userId: UserId,
    dto: { reason?: string; expiresIn?: number },
    ctx: AdminContext,
  ) {
    return this.users.adminBanUser(userId, dto, ctx);
  }

  adminUnbanUser(userId: UserId, ctx: AdminContext) {
    return this.users.adminUnbanUser(userId, ctx);
  }

  adminDeleteUser(userId: UserId, ctx: AdminContext) {
    return this.users.adminDeleteUser(userId, ctx);
  }

  adminSendPasswordResetCode(userId: UserId, ctx: AdminContext) {
    return this.userAccess.adminSendPasswordResetCode(userId, ctx);
  }

  adminForceVerifyEmail(userId: UserId, ctx: AdminContext) {
    return this.userAccess.adminForceVerifyEmail(userId, ctx);
  }

  adminDisable2FA(userId: UserId, ctx: AdminContext) {
    return this.userAccess.adminDisable2FA(userId, ctx);
  }

  adminListUserSessions(userId: UserId) {
    return this.userAccess.adminListUserSessions(userId);
  }

  adminRevokeSession(userId: UserId, sessionId: SessionId, ctx: AdminContext) {
    return this.userAccess.adminRevokeSession(userId, sessionId, ctx);
  }

  adminRevokeAllSessions(userId: UserId, ctx: AdminContext) {
    return this.userAccess.adminRevokeAllSessions(userId, ctx);
  }

  // ── Subscriptions (pa06/pa07) and webhooks (pa13/pa14) ─────────────────

  getAllSubscriptions(q: AdminSubscriptionListQueryDto = {}) {
    return this.subscriptions.getAllSubscriptions(q);
  }

  getSubscriptionDetail(id: string, ctx: AdminContext) {
    return this.subscriptions.getSubscriptionDetail(id, ctx);
  }

  getWebhookEvents(q: AdminWebhookListQueryDto = {}) {
    return this.webhooks.getWebhookEvents(q);
  }

  getWebhookEventDetail(id: string) {
    return this.webhooks.getWebhookEventDetail(id);
  }

  retryWebhookEvent(id: string, ctx: AdminContext) {
    return this.webhooks.retryWebhookEvent(id, ctx);
  }

  // ── Plans (D22) ────────────────────────────────────────────────────────

  getAllPlans() {
    return this.plans.getAllPlans();
  }

  getPlanDetail(id: PlanId) {
    return this.plans.getPlanDetail(id);
  }

  createPlan(dto: CreatePlanDto, ctx: AdminContext) {
    return this.plans.createPlan(dto, ctx);
  }

  updatePlan(id: PlanId, dto: UpdatePlanDto, ctx: AdminContext) {
    return this.plans.updatePlan(id, dto, ctx);
  }

  archivePlan(id: PlanId, ctx: AdminContext) {
    return this.plans.archivePlan(id, ctx);
  }

  createPlanVersion(id: PlanId, dto: PlanVersionInput, ctx: AdminContext) {
    return this.plans.createPlanVersion(id, dto, ctx);
  }

  // ── Platform settings, overview, activity ──────────────────────────────

  getPlatformSettings() {
    return this.settings.getPlatformSettings();
  }

  updatePlatformSettings(updates: Record<string, string>, ctx: AdminContext) {
    return this.settings.updatePlatformSettings(updates, ctx);
  }

  getOverview(now = new Date()) {
    return this.overview.getOverview(now);
  }

  getActivityFeed(limit: number = 20, since?: string) {
    return this.overview.getActivityFeed(limit, since);
  }

  // ── Audit logs and streamed exports (BE-PA-30, pa15) ───────────────────

  getAuditLogs(
    page: number = 1,
    limit: number = 50,
    filters: AuditLogFilters = {},
  ) {
    return this.auditExports.getAuditLogs(page, limit, filters);
  }

  listPlatformAudit(q: PlatformAuditListQueryDto = {}) {
    return this.auditExports.listPlatformAudit(q);
  }

  exportBusinessesBatch(
    filters: BusinessListFilters,
    cursor: string | null,
    take: number,
  ) {
    return this.auditExports.exportBusinessesBatch(filters, cursor, take);
  }

  exportUsersBatch(
    filters: UserListFilters,
    cursor: string | null,
    take: number,
  ) {
    return this.auditExports.exportUsersBatch(filters, cursor, take);
  }

  exportSubscriptionsBatch(
    filters: SubscriptionListFilters,
    cursor: string | null,
    take: number,
  ) {
    return this.auditExports.exportSubscriptionsBatch(filters, cursor, take);
  }

  exportAuditLogsBatch(
    filters: AuditLogFilters & { businessId?: string },
    cursor: string | null,
    take: number,
  ) {
    return this.auditExports.exportAuditLogsBatch(filters, cursor, take);
  }

  exportPlatformAuditBatch(
    filters: PlatformAuditFilters,
    cursor: string | null,
    take: number,
  ) {
    return this.auditExports.exportPlatformAuditBatch(filters, cursor, take);
  }

  auditExport(
    ctx: AdminContext,
    what: string,
    filters: Record<string, unknown>,
  ) {
    return this.auditExports.auditExport(ctx, what, filters);
  }
}
