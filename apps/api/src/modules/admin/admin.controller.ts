import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  Logger,
  ParseIntPipe,
  NotFoundException,
  GoneException,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import { AdminService, type AdminContext } from './admin.service';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { BULK_STEP_UP_THRESHOLD } from 'src/lib/auth/step-up';
import { streamCsv, UserSession } from 'src/lib/common';
import { BusinessBillingService } from 'src/modules/subscription';
import {
  MaintenanceService,
  MaintenanceStatusDto,
  UpdateMaintenanceDto,
  maintenanceStatusOf,
} from 'src/modules/maintenance';
import { UpdateBusinessStatusDto } from './dto/update-business-status.dto';
import { CreatePlanDto } from './dto/create-plan.dto';
import { UpdatePlanDto } from './dto/update-plan.dto';
import { BulkUserActionDto } from './dto/bulk-user-action.dto';
import { BulkBusinessActionDto } from './dto/bulk-business-action.dto';
import {
  AdminUpdateBusinessDto,
  AdminUpdateUserProfileDto,
} from './dto/admin-update.dto';
import {
  AdminSubscriptionDetailResponseDto,
  AdminSubscriptionListResponseDto,
} from './dto/admin-subscriptions.dto';
import {
  AdminBillingActionResultDto,
  AdminCancelSubscriptionDto,
  AdminChangePlanDto,
  AdminCompDto,
  AdminExtendTrialDto,
  AdminUpdateRoleDto,
  CreatePlanVersionDto,
  PlatformAuditListDto,
  RevealDto,
  RevealedOrderCustomerDto,
  StartImpersonationDto,
  StartImpersonationResponseDto,
  StepUpDto,
  StepUpStatusDto,
  TransferOwnershipDto,
} from './dto/admin-console.dto';
import { BanUserDto } from './dto/ban-user.dto';
import {
  AdminBusinessDetailResponseDto,
  AdminBusinessListDto,
  AdminBusinessOrderListDto,
  AdminBusinessPaymentListDto,
  AdminOverviewDto,
  AdminPlanDetailResponseDto,
  AdminPlanListDto,
  AdminPlanMutationResponseDto,
  AdminTenantAuditListDto,
  AdminUserDetailResponseDto,
  AdminUserListDto,
  AdminUserSessionDto,
  AdminWebhookDetailResponseDto,
  AdminWebhookListDto,
  AdminWebhookRetryResponseDto,
} from './dto/admin-responses.dto';
import { Request, Response } from 'express';
import { AdminStepUpService, adminRequires2fa } from './admin-step-up.service';
import {
  ADMIN_SESSION_COOKIE,
  AdminImpersonationService,
} from './admin-impersonation.service';
import { AdminTwoFactorGuard, AllowWithout2fa } from './admin-two-factor.guard';

const day = () => new Date().toISOString().split('T')[0];
const optionalDate = (v?: string) => {
  if (!v) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

/**
 * The admin console API (platform-admin brief §12.2). SUPER_ADMIN only
 * (`@Roles`, verified fresh per request) and, from phase B, two-step
 * verification on (`AdminTwoFactorGuard`, D15). Sensitive actions also need
 * a recent step-up (`POST /admin/step-up`). Every mutation and every read of
 * tenant data writes a platform audit row.
 */
@Controller('admin')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
export class AdminController {
  private readonly logger = new Logger(AdminController.name);

  constructor(
    private adminService: AdminService,
    private readonly billing: BusinessBillingService,
    private readonly stepUp: AdminStepUpService,
    private readonly impersonation: AdminImpersonationService,
    private readonly maintenance: MaintenanceService,
  ) {}

  /** The acting admin and request origin, for the platform audit row. */
  private ctx(session: UserSession, req: Request): AdminContext {
    const ua = req.headers['user-agent'];
    return {
      adminId: session.user.id,
      ipAddress: req.ip,
      userAgent: Array.isArray(ua) ? ua[0] : ua,
    };
  }

  // ==================== STEP-UP (D15) ====================

  /** Whether this session stepped up in the last 15 minutes. */
  @Get('step-up')
  @AllowWithout2fa()
  @ApiOkResponse({ type: StepUpStatusDto })
  async stepUpStatus(
    @Session() session: UserSession,
  ): Promise<StepUpStatusDto> {
    const s = await this.stepUp.status(session.user.id, session.session?.id);
    return { ...s, twoFactorRequired: adminRequires2fa() };
  }

  /** Re-enter a 2FA (or backup) code; opens a 15-minute step-up window. */
  @Post('step-up')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOkResponse({ type: StepUpStatusDto })
  async verifyStepUp(
    @Body() dto: StepUpDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<StepUpStatusDto> {
    const s = await this.stepUp.verify(
      { ...this.ctx(session, req), sessionId: session.session?.id },
      dto.code,
      req.headers,
    );
    return {
      ...s,
      twoFactorEnabled: true,
      twoFactorRequired: adminRequires2fa(),
    };
  }

  // ==================== OVERVIEW ====================

  /** pa01: figures (MRR, paying, trials, at risk) and the attention list. */
  @Get('overview')
  @ApiOkResponse({ type: AdminOverviewDto })
  getOverview(): Promise<AdminOverviewDto> {
    return this.adminService.getOverview();
  }

  /**
   * Retired (BE-PA-27): its revenue was tenant payments without refunds and
   * its month was the server's. Platform figures are `GET /admin/metrics/*`;
   * live stats moved to `AdminMetricsController`.
   */
  @Get('stats')
  @ApiOperation({ deprecated: true, summary: 'Retired (410)' })
  @HttpCode(HttpStatus.GONE)
  getPlatformStats(): never {
    throw new GoneException({
      code: 'ENDPOINT_RETIRED',
      message: 'Platform figures moved to GET /admin/metrics/overview.',
      details: { replacement: 'GET /admin/metrics/overview' },
    });
  }

  // ==================== BUSINESSES (pa02, pa03) ====================

  @Get('businesses')
  @ApiOkResponse({ type: AdminBusinessListDto })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'type', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'sortBy', required: false })
  @ApiQuery({ name: 'sortOrder', required: false })
  @ApiQuery({ name: 'plan', required: false })
  @ApiQuery({ name: 'billingStatus', required: false })
  async listAllBusinesses(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('search') search?: string,
    @Query('plan') plan?: string,
    @Query('billingStatus') billingStatus?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
  ) {
    return this.adminService.listAllBusinesses(page, limit, {
      status,
      type,
      search,
      plan,
      billingStatus,
      sortBy,
      sortOrder,
    });
  }

  /** Streamed CSV of the filtered businesses (BE-PA-30). */
  @Get('businesses/export')
  async exportBusinesses(
    @Res() res: Response,
    @Session() session: UserSession,
    @Req() req: Request,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('search') search?: string,
    @Query('plan') plan?: string,
    @Query('billingStatus') billingStatus?: string,
  ) {
    const filters = { status, type, search, plan, billingStatus };
    await this.adminService.auditExport(
      this.ctx(session, req),
      'businesses',
      filters,
    );
    await streamCsv(res, {
      filename: `businesses-${day()}.csv`,
      headers: [
        'Name',
        'Type',
        'Owner',
        'Plan',
        'Billing status',
        'Status',
        'Created',
        'Orders',
        'Team size',
      ],
      batch: (cursor: string | null, take) =>
        this.adminService.exportBusinessesBatch(filters, cursor, take),
    });
  }

  @Get('businesses/:id')
  @ApiOkResponse({ type: AdminBusinessDetailResponseDto })
  async getBusinessDetails(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const business = await this.adminService.getBusinessDetails(
      id,
      this.ctx(session, req),
    );
    if (!business) {
      throw new NotFoundException(`Business with ID ${id} not found`);
    }
    return { business };
  }

  @Patch('businesses/:id')
  @HttpCode(HttpStatus.OK)
  async updateBusinessDetails(
    @Param('id') id: string,
    @Body() dto: AdminUpdateBusinessDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const business = await this.adminService.adminUpdateBusiness(
      id,
      dto,
      this.ctx(session, req),
    );
    return { message: 'Business updated', business };
  }

  @Delete('businesses/:id')
  @HttpCode(HttpStatus.OK)
  async deleteBusiness(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.adminService.adminDeleteBusiness(id, this.ctx(session, req));
    return { message: 'Business deleted' };
  }

  @Patch('businesses/:id/status')
  @HttpCode(HttpStatus.OK)
  async updateBusinessStatus(
    @Param('id') id: string,
    @Body() dto: UpdateBusinessStatusDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const business = await this.adminService.updateBusinessStatus(
      id,
      dto.status,
      this.ctx(session, req),
      dto.reason,
    );
    return { message: 'Business status updated successfully', business };
  }

  @Post('businesses/:id/transfer-ownership')
  @HttpCode(HttpStatus.OK)
  async transferBusinessOwnership(
    @Param('id') businessId: string,
    @Body() dto: TransferOwnershipDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminTransferOwnership(
      businessId,
      dto.newOwnerId,
      this.ctx(session, req),
      dto.reason,
    );
  }

  /** Orders tab (masked customer, D19). One read audit per page view. */
  @Get('businesses/:id/orders')
  @ApiOkResponse({ type: AdminBusinessOrderListDto })
  @ApiQuery({ name: 'status', required: false })
  async getBusinessOrders(
    @Param('id') businessId: string,
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Query('status') status: string | undefined,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminGetBusinessOrders(
      businessId,
      this.ctx(session, req),
      page,
      limit,
      status,
    );
  }

  /** Reveal one order's customer details: reason required, audited (D19). */
  @Post('businesses/:id/orders/:orderId/reveal')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOkResponse({ type: RevealedOrderCustomerDto })
  revealOrderCustomer(
    @Param('id') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: RevealDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<RevealedOrderCustomerDto> {
    return this.adminService.revealOrderCustomer(
      businessId,
      orderId,
      dto.reason,
      this.ctx(session, req),
    );
  }

  /** Payments tab (no gateway response, no customer details, D19). */
  @Get('businesses/:id/payments')
  @ApiOkResponse({ type: AdminBusinessPaymentListDto })
  async getBusinessPayments(
    @Param('id') businessId: string,
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminGetBusinessPayments(
      businessId,
      this.ctx(session, req),
      page,
      limit,
    );
  }

  @Get('businesses/:id/audit-logs')
  @ApiOkResponse({ type: AdminTenantAuditListDto })
  async getBusinessAuditLogs(
    @Param('id') businessId: string,
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 50,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminGetBusinessAuditLogs(
      businessId,
      this.ctx(session, req),
      page,
      limit,
    );
  }

  /** Suspend/activate up to 50; over 10 needs step-up (§8). */
  @Post('businesses/bulk-action')
  @HttpCode(HttpStatus.OK)
  async bulkBusinessAction(
    @Body() dto: BulkBusinessActionDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    if (dto.ids.length > BULK_STEP_UP_THRESHOLD) {
      await this.stepUp.require(session.session?.id, 'bulk.businesses');
    }
    const result = await this.adminService.bulkBusinessAction(
      dto,
      this.ctx(session, req),
    );
    return { message: `Bulk business action completed`, ...result };
  }

  // ==================== USERS (pa04, pa05) ====================

  @Get('users')
  @ApiOkResponse({ type: AdminUserListDto })
  @ApiQuery({ name: 'banned', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'role', required: false })
  @ApiQuery({ name: 'sortBy', required: false })
  @ApiQuery({ name: 'sortOrder', required: false })
  @ApiQuery({ name: 'twoFactor', required: false })
  async listAllUsers(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Query('banned') banned?: string,
    @Query('twoFactor') twoFactor?: string,
    @Query('search') search?: string,
    @Query('role') role?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
  ) {
    return this.adminService.listAllUsers(page, limit, {
      banned: banned === 'true' ? true : banned === 'false' ? false : undefined,
      twoFactor:
        twoFactor === 'true' ? true : twoFactor === 'false' ? false : undefined,
      search,
      role,
      sortBy,
      sortOrder,
    });
  }

  /** Streamed CSV of the filtered users (BE-PA-30). */
  @Get('users/export')
  async exportUsers(
    @Res() res: Response,
    @Session() session: UserSession,
    @Req() req: Request,
    @Query('banned') banned?: string,
    @Query('twoFactor') twoFactor?: string,
    @Query('search') search?: string,
    @Query('role') role?: string,
  ) {
    const filters = {
      banned: banned === 'true' ? true : banned === 'false' ? false : undefined,
      twoFactor:
        twoFactor === 'true' ? true : twoFactor === 'false' ? false : undefined,
      search,
      role,
    };
    await this.adminService.auditExport(
      this.ctx(session, req),
      'users',
      filters,
    );
    await streamCsv(res, {
      filename: `users-${day()}.csv`,
      headers: [
        'Name',
        'Email',
        'Role',
        'Verified',
        '2FA',
        'Banned',
        'Created',
        'Businesses owned',
        'Memberships',
      ],
      batch: (cursor: string | null, take) =>
        this.adminService.exportUsersBatch(filters, cursor, take),
    });
  }

  @Get('users/:id')
  @ApiOkResponse({ type: AdminUserDetailResponseDto })
  async getUserDetails(@Param('id') id: string) {
    const user = await this.adminService.getUserDetails(id);
    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }
    return { user };
  }

  @Patch('users/:id/profile')
  @HttpCode(HttpStatus.OK)
  async updateUserProfile(
    @Param('id') id: string,
    @Body() dto: AdminUpdateUserProfileDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const user = await this.adminService.updateUserProfile(
      id,
      dto,
      this.ctx(session, req),
    );
    return { message: 'User profile updated', user };
  }

  /**
   * Platform role: `user` or `super_admin` (BE-PA-03, BE-37). Never self,
   * never the last super admin; granting super_admin needs step-up (§8).
   */
  @Patch('users/:id/role')
  @HttpCode(HttpStatus.OK)
  async updateUserRole(
    @Param('id') id: string,
    @Body() dto: AdminUpdateRoleDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    if (dto.role === 'super_admin') {
      await this.stepUp.require(session.session?.id, 'role.grant_super_admin');
    }
    const user = await this.adminService.updateUserGlobalRole(
      id,
      dto.role,
      this.ctx(session, req),
      dto.reason,
    );
    return { message: 'User role updated successfully', user };
  }

  @Post('users/:id/ban')
  @HttpCode(HttpStatus.OK)
  async banUser(
    @Param('id') userId: string,
    @Body() dto: BanUserDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminBanUser(userId, dto, this.ctx(session, req));
  }

  @Post('users/:id/unban')
  @HttpCode(HttpStatus.OK)
  async unbanUser(
    @Param('id') userId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminUnbanUser(userId, this.ctx(session, req));
  }

  /**
   * Retired (BE-PA-04): it returned a "temporary password" that was never
   * stored and never worked. Use `send-reset-code`.
   */
  @Post('users/:id/reset-password')
  @HttpCode(HttpStatus.GONE)
  resetUserPassword(): never {
    throw new GoneException({
      code: 'ENDPOINT_RETIRED',
      message: 'Send the user a reset code instead.',
      details: { replacement: 'POST /admin/users/:id/send-reset-code' },
    });
  }

  @Post('users/:id/send-reset-code')
  @HttpCode(HttpStatus.OK)
  sendResetCode(
    @Param('id') userId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminSendPasswordResetCode(
      userId,
      this.ctx(session, req),
    );
  }

  @Post('users/:id/verify-email')
  @HttpCode(HttpStatus.OK)
  async forceVerifyEmail(
    @Param('id') userId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminForceVerifyEmail(
      userId,
      this.ctx(session, req),
    );
  }

  @Post('users/:id/disable-2fa')
  @HttpCode(HttpStatus.OK)
  async disable2FA(
    @Param('id') userId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminDisable2FA(userId, this.ctx(session, req));
  }

  @Get('users/:id/sessions')
  @ApiOkResponse({ type: [AdminUserSessionDto] })
  async getUserSessions(@Param('id') userId: string) {
    return this.adminService.adminListUserSessions(userId);
  }

  @Delete('users/:id/sessions/:sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeUserSession(
    @Param('id') userId: string,
    @Param('sessionId') sessionId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.adminService.adminRevokeSession(
      userId,
      sessionId,
      this.ctx(session, req),
    );
  }

  @Delete('users/:id/sessions')
  @HttpCode(HttpStatus.OK)
  async revokeAllUserSessions(
    @Param('id') userId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminRevokeAllSessions(
      userId,
      this.ctx(session, req),
    );
  }

  /** Refused while they own businesses or pay for a plan; anonymises. */
  @Delete('users/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteUser(
    @Param('id') userId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.adminService.adminDeleteUser(userId, this.ctx(session, req));
  }

  /** Ban/unban up to 50; over 10 needs step-up (§8). */
  @Post('users/bulk-action')
  @HttpCode(HttpStatus.OK)
  async bulkUserAction(
    @Body() dto: BulkUserActionDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    if (dto.ids.length > BULK_STEP_UP_THRESHOLD) {
      await this.stepUp.require(session.session?.id, 'bulk.users');
    }
    const result = await this.adminService.bulkUserAction(
      dto,
      this.ctx(session, req),
    );
    return { message: `Bulk user action completed`, ...result };
  }

  // ==================== IMPERSONATION (pa19, D16) ====================

  /**
   * Start a support session as the user: reason required, read-only by
   * default (write mode needs step-up), 30 minutes (max 60). The user is
   * emailed and sees it on their Security page. Stop is
   * `POST /admin/impersonate/stop` (AdminImpersonationController).
   */
  @Post('users/:id/impersonate')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StartImpersonationResponseDto })
  async startImpersonation(
    @Param('id') targetUserId: string,
    @Body() dto: StartImpersonationDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StartImpersonationResponseDto> {
    const sessionId = session.session?.id;
    if (!sessionId) {
      throw new NotFoundException('Could not determine the current session');
    }
    const cookie = await this.impersonation.cookieConfig();
    const result = await this.impersonation.start(
      { ...this.ctx(session, req), sessionId },
      targetUserId,
      {
        reason: dto.reason,
        mode: dto.mode ?? 'read',
        durationMinutes: dto.durationMinutes,
      },
    );
    const ttl = result.expiresAt.getTime() - Date.now() + 10 * 60_000;
    // The admin's own signed session cookie, kept as proof for stop.
    const adminCookie = req.cookies?.[cookie.name];
    if (typeof adminCookie === 'string' && adminCookie) {
      res.cookie(ADMIN_SESSION_COOKIE, adminCookie, {
        ...cookie.options,
        maxAge: ttl,
      });
    }
    // The support session, signed the way Better Auth signs it.
    res.cookie(
      cookie.name,
      this.impersonation.signedAdminCookie(result.sessionToken, cookie.secret),
      { ...cookie.options, maxAge: ttl },
    );
    return {
      success: true,
      impersonationId: result.impersonationId,
      mode: result.mode,
      expiresAt: result.expiresAt,
      targetUser: result.targetUser,
    };
  }

  // ==================== SUBSCRIPTIONS (pa06, pa07) ====================

  @Get('subscriptions')
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'planId', required: false })
  @ApiQuery({ name: 'source', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'businessId', required: false })
  @ApiOkResponse({ type: AdminSubscriptionListResponseDto })
  async getAllSubscriptions(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Query('status') status?: string,
    @Query('planId') planId?: string,
    @Query('source') source?: string,
    @Query('search') search?: string,
    @Query('businessId') businessId?: string,
  ): Promise<AdminSubscriptionListResponseDto> {
    return this.adminService.getAllSubscriptions(page, limit, {
      status,
      planId,
      source,
      search,
      businessId,
    });
  }

  /** Streamed CSV (payer masked, MRR in rupees) (BE-PA-30). */
  @Get('subscriptions/export')
  async exportSubscriptions(
    @Res() res: Response,
    @Session() session: UserSession,
    @Req() req: Request,
    @Query('status') status?: string,
    @Query('planId') planId?: string,
    @Query('source') source?: string,
    @Query('search') search?: string,
  ) {
    const filters = { status, planId, source, search };
    await this.adminService.auditExport(
      this.ctx(session, req),
      'subscriptions',
      filters,
    );
    await streamCsv(res, {
      filename: `subscriptions-${day()}.csv`,
      headers: [
        'Business',
        'Payer',
        'Plan',
        'Status',
        'Source',
        'MRR (INR)',
        'Period end',
        'Dodo subscription',
      ],
      batch: (cursor: string | null, take) =>
        this.adminService.exportSubscriptionsBatch(filters, cursor, take),
    });
  }

  @Get('subscriptions/:id')
  @ApiOkResponse({ type: AdminSubscriptionDetailResponseDto })
  getSubscriptionDetail(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AdminSubscriptionDetailResponseDto> {
    return this.adminService.getSubscriptionDetail(id, this.ctx(session, req));
  }

  /**
   * Admin billing actions (pa07, §4 step 15, BE-PA-10): through the owner's
   * billing service and Dodo, a reason on each, audited. Never a raw
   * status or period write.
   */
  @Post('subscriptions/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AdminBillingActionResultDto })
  async cancelSubscription(
    @Param('id') id: string,
    @Body() dto: AdminCancelSubscriptionDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AdminBillingActionResultDto> {
    const r = await this.billing.adminCancel(
      id,
      dto.mode ?? 'period_end',
      dto.reason,
      this.ctx(session, req),
    );
    return {
      result: r.cancelAtPeriodEnd ? 'cancel_scheduled' : 'canceled',
    };
  }

  @Post('subscriptions/:id/change-plan')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AdminBillingActionResultDto })
  async changeSubscriptionPlan(
    @Param('id') id: string,
    @Body() dto: AdminChangePlanDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AdminBillingActionResultDto> {
    const r = await this.billing.adminChangePlan(
      id,
      dto.planSlug,
      dto.reason,
      this.ctx(session, req),
    );
    return { result: r.status, effectiveAt: r.effectiveAt };
  }

  @Post('subscriptions/:id/extend-trial')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AdminBillingActionResultDto })
  async extendTrial(
    @Param('id') id: string,
    @Body() dto: AdminExtendTrialDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AdminBillingActionResultDto> {
    const r = await this.billing.adminExtendTrial(
      id,
      dto.days,
      dto.reason,
      this.ctx(session, req),
    );
    return { result: 'trial_extended', trialEndsAt: r.trialEndsAt };
  }

  @Post('subscriptions/:id/comp')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AdminBillingActionResultDto })
  async compSubscription(
    @Param('id') id: string,
    @Body() dto: AdminCompDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AdminBillingActionResultDto> {
    const r = await this.billing.adminComp(
      id,
      { planSlug: dto.planSlug, until: dto.until },
      dto.reason,
      this.ctx(session, req),
    );
    return {
      result: 'comped',
      compUntil: r.compUntil,
      subscriptionId: r.subscriptionId,
    };
  }

  /**
   * The phase-A shapes (PATCH, no reason) stay retired: use the POST routes
   * above. Bulk subscription actions are removed for good (BE-PA-02).
   */
  @Patch('subscriptions/:id/cancel')
  @HttpCode(HttpStatus.GONE)
  retiredCancel(): never {
    this.retired('POST /admin/subscriptions/:id/cancel');
  }

  @Patch('subscriptions/:id/extend-trial')
  @HttpCode(HttpStatus.GONE)
  retiredExtendTrial(): never {
    this.retired('POST /admin/subscriptions/:id/extend-trial');
  }

  @Patch('subscriptions/:id/change-plan')
  @HttpCode(HttpStatus.GONE)
  retiredChangePlan(): never {
    this.retired('POST /admin/subscriptions/:id/change-plan');
  }

  @Post('subscriptions/bulk-action')
  @HttpCode(HttpStatus.GONE)
  retiredBulk(): never {
    this.retired(null);
  }

  private retired(replacement: string | null): never {
    throw new GoneException({
      code: 'ENDPOINT_RETIRED',
      message: replacement
        ? 'This route moved: admin billing actions need a reason and go through Dodo.'
        : 'Bulk subscription actions were removed; act on one subscription at a time.',
      details: { replacement },
    });
  }

  // ==================== WEBHOOKS (pa13, pa14) ====================

  @Get('webhooks')
  @ApiOkResponse({ type: AdminWebhookListDto })
  @ApiQuery({ name: 'provider', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'eventType', required: false })
  @ApiQuery({ name: 'startDate', required: false })
  @ApiQuery({ name: 'endDate', required: false })
  @ApiQuery({ name: 'businessId', required: false })
  async getWebhookEvents(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 50,
    @Query('provider') provider?: string,
    @Query('status') status?: string,
    @Query('eventType') eventType?: string,
    @Query('businessId') businessId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.adminService.getWebhookEvents(page, limit, {
      provider,
      status,
      eventType,
      businessId,
      startDate: optionalDate(startDate),
      endDate: optionalDate(endDate),
    });
  }

  @Get('webhooks/:id')
  @ApiOkResponse({ type: AdminWebhookDetailResponseDto })
  async getWebhookEventDetail(@Param('id') id: string) {
    const event = await this.adminService.getWebhookEventDetail(id);
    if (!event) {
      throw new NotFoundException(`Webhook event with ID ${id} not found`);
    }
    return { event };
  }

  /** Re-runs the handler from the stored payload (BE-PA-14); audited. */
  @Post('webhooks/:id/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AdminWebhookRetryResponseDto })
  async retryWebhookEvent(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const event = await this.adminService.retryWebhookEvent(
      id,
      this.ctx(session, req),
    );
    return { message: 'Webhook event retried', event };
  }

  // ==================== AUDIT (pa15) ====================

  /** Tenant audit logs across businesses (actor emails masked). */
  @Get('audit-logs')
  async getAuditLogs(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 50,
    @Query('userId') userId?: string,
    @Query('resource') resource?: string,
    @Query('action') action?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.adminService.getAuditLogs(page, limit, {
      userId,
      resource,
      action,
      startDate: optionalDate(startDate),
      endDate: optionalDate(endDate),
    });
  }

  @Get('audit-logs/export')
  async exportAuditLogs(
    @Res() res: Response,
    @Session() session: UserSession,
    @Req() req: Request,
    @Query('userId') userId?: string,
    @Query('resource') resource?: string,
    @Query('action') action?: string,
    @Query('businessId') businessId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    const filters = {
      userId,
      resource,
      action,
      restaurantId: businessId,
      startDate: optionalDate(startDate),
      endDate: optionalDate(endDate),
    };
    await this.adminService.auditExport(
      this.ctx(session, req),
      'audit_logs',
      filters,
    );
    await streamCsv(res, {
      filename: `audit-logs-${day()}.csv`,
      headers: [
        'Timestamp',
        'User',
        'Action',
        'Resource',
        'Business',
        'IP address',
      ],
      batch: (cursor: string | null, take) =>
        this.adminService.exportAuditLogsBatch(filters, cursor, take),
    });
  }

  /** Platform audit, newest first, cursor-paged (pa15). */
  @Get('audit/platform')
  @ApiQuery({ name: 'actor', required: false })
  @ApiQuery({ name: 'action', required: false })
  @ApiQuery({ name: 'targetType', required: false })
  @ApiQuery({ name: 'target', required: false })
  @ApiQuery({ name: 'businessId', required: false })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiOkResponse({ type: PlatformAuditListDto })
  listPlatformAudit(
    @Query('actor') actor?: string,
    @Query('action') action?: string,
    @Query('targetType') targetType?: string,
    @Query('target') target?: string,
    @Query('businessId') businessId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('cursor') cursor?: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 50,
  ): Promise<PlatformAuditListDto> {
    return this.adminService.listPlatformAudit(
      {
        actor,
        action,
        targetType,
        target,
        businessId,
        from: optionalDate(from),
        to: optionalDate(to),
      },
      cursor,
      limit,
    );
  }

  /** Streamed CSV of the filtered platform audit (filters before export). */
  @Get('audit/platform/export')
  async exportPlatformAudit(
    @Res() res: Response,
    @Session() session: UserSession,
    @Req() req: Request,
    @Query('actor') actor?: string,
    @Query('action') action?: string,
    @Query('targetType') targetType?: string,
    @Query('target') target?: string,
    @Query('businessId') businessId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const filters = {
      actor,
      action,
      targetType,
      target,
      businessId,
      from: optionalDate(from),
      to: optionalDate(to),
    };
    await this.adminService.auditExport(
      this.ctx(session, req),
      'platform_audit',
      filters,
    );
    await streamCsv(res, {
      filename: `platform-audit-${day()}.csv`,
      headers: [
        'Time',
        'Actor',
        'Action',
        'Target type',
        'Target',
        'Business',
        'Reason',
        'Before',
        'After',
        'IP',
      ],
      batch: (cursor: string | null, take) =>
        this.adminService.exportPlatformAuditBatch(filters, cursor, take),
    });
  }

  @Get('activity-feed')
  async getActivityFeed(
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Query('since') since?: string,
  ) {
    const activities = await this.adminService.getActivityFeed(limit, since);
    return { activities };
  }

  // ==================== PLANS (pa08, pa09, D22) ====================

  @Get('plans')
  @ApiOkResponse({ type: AdminPlanListDto })
  async getAllPlans() {
    const plans = await this.adminService.getAllPlans();
    return { plans };
  }

  @Get('plans/:id')
  @ApiOkResponse({ type: AdminPlanDetailResponseDto })
  async getPlanDetail(@Param('id') id: string) {
    const plan = await this.adminService.getPlanDetail(id);
    return { plan };
  }

  /** A new plan sets a price and product: step-up (§8). */
  @Post('plans')
  @HttpCode(HttpStatus.CREATED)
  async createPlan(
    @Body() dto: CreatePlanDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.stepUp.require(session.session?.id, 'plan.create');
    const plan = await this.adminService.createPlan(
      dto,
      this.ctx(session, req),
    );
    return { message: 'Plan created successfully', plan };
  }

  /**
   * Edit a plan. With live or scheduled subscribers, price, currency,
   * product and limits are frozen (`PLAN_FROZEN`): create a version. A
   * price or product change on an unused plan needs step-up.
   */
  @Patch('plans/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AdminPlanMutationResponseDto })
  async updatePlan(
    @Param('id') id: string,
    @Body() dto: UpdatePlanDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    if (
      dto.priceMonthly !== undefined ||
      dto.priceYearly !== undefined ||
      dto.dodoProductId !== undefined ||
      dto.currency !== undefined
    ) {
      await this.stepUp.require(session.session?.id, 'plan.price');
    }
    const plan = await this.adminService.updatePlan(
      id,
      dto,
      this.ctx(session, req),
    );
    return { message: 'Plan updated successfully', plan };
  }

  /** A new version of a plan with subscribers (D22); step-up. */
  @Post('plans/:id/versions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOkResponse({ type: AdminPlanMutationResponseDto })
  async createPlanVersion(
    @Param('id') id: string,
    @Body() dto: CreatePlanVersionDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.stepUp.require(session.session?.id, 'plan.version');
    const plan = await this.adminService.createPlanVersion(
      id,
      dto,
      this.ctx(session, req),
    );
    return { message: 'New plan version created', plan };
  }

  @Patch('plans/:id/archive')
  @HttpCode(HttpStatus.OK)
  async archivePlan(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const plan = await this.adminService.archivePlan(
      id,
      this.ctx(session, req),
    );
    return {
      message: `Plan ${plan.status === 'archived' ? 'archived' : 'restored'} successfully`,
      plan,
    };
  }

  // ==================== MAINTENANCE (pa18, D17) ====================

  @Get('maintenance')
  @ApiOkResponse({ type: MaintenanceStatusDto })
  async getMaintenance(): Promise<MaintenanceStatusDto> {
    return maintenanceStatusOf(await this.maintenance.getState());
  }

  /** Turning maintenance on needs step-up; off doesn't. Audited. */
  @Put('maintenance')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: MaintenanceStatusDto })
  async setMaintenance(
    @Body() dto: UpdateMaintenanceDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<MaintenanceStatusDto> {
    if (dto.on) {
      await this.stepUp.require(session.session?.id, 'maintenance.on');
    }
    const s = await this.maintenance.setState(
      {
        on: dto.on,
        message: dto.message ?? null,
        until: dto.until ?? null,
        startsAt: dto.startsAt ?? null,
      },
      this.ctx(session, req),
    );
    return maintenanceStatusOf(s);
  }

  // ==================== SYSTEM ====================

  /**
   * Retired (BE-PA-27): `byPlan` multiplied display prices, `byMethod` was
   * tenant money and the refund rate counted rows. MRR by month is
   * `GET /admin/metrics/mrr`, cash is `GET /admin/metrics/collected`.
   */
  @Get('revenue-breakdown')
  @ApiOperation({ deprecated: true, summary: 'Retired (410)' })
  @HttpCode(HttpStatus.GONE)
  getRevenueBreakdown(): never {
    throw new GoneException({
      code: 'ENDPOINT_RETIRED',
      message:
        'Revenue moved to GET /admin/metrics/mrr and /admin/metrics/collected.',
      details: { replacement: 'GET /admin/metrics/mrr' },
    });
  }

  @Get('settings')
  async getPlatformSettings() {
    return this.adminService.getPlatformSettings();
  }

  /**
   * Retired (BE-38): maintenance is the only platform setting and has its
   * own validated, step-up route.
   */
  @Patch('settings')
  @HttpCode(HttpStatus.GONE)
  updatePlatformSettings(): never {
    throw new GoneException({
      code: 'ENDPOINT_RETIRED',
      message:
        'Platform settings are maintenance only; use PUT /admin/maintenance.',
      details: { replacement: 'PUT /admin/maintenance' },
    });
  }
}
