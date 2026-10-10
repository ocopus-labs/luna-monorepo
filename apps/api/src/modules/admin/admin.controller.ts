import {
  Controller,
  Get,
  Post,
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
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { Roles, Session, AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { AdminService, type AdminContext } from './admin.service';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { generateCsv, UserSession } from 'src/lib/common';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import { UpdateBusinessStatusDto } from './dto/update-business-status.dto';
import { UpdateUserRoleDto } from './dto/update-user-role.dto';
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
import { BanUserDto } from './dto/ban-user.dto';
import { Request, Response } from 'express';

@Controller('admin')
@UsePipes(new ValidationPipe({ transform: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
export class AdminController {
  private readonly logger = new Logger(AdminController.name);

  constructor(private adminService: AdminService) {}

  /** The acting admin and request origin, for the platform audit row. */
  private ctx(session: UserSession, req: Request): AdminContext {
    const ua = req.headers['user-agent'];
    return {
      adminId: session.user.id,
      ipAddress: req.ip,
      userAgent: Array.isArray(ua) ? ua[0] : ua,
    };
  }

  /**
   * Get platform-wide statistics
   */
  @Get('stats')
  async getPlatformStats() {
    const stats = await this.adminService.getPlatformStats();
    return { stats };
  }

  /**
   * Get live monitoring stats (orders today, payments, webhook health, hourly data)
   */
  @Get('live-stats')
  async getLiveStats() {
    const stats = await this.adminService.getLiveStats();
    return stats;
  }

  /**
   * List all businesses with pagination and filters
   */
  @Get('businesses')
  async listAllBusinesses(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('search') search?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
  ) {
    const result = await this.adminService.listAllBusinesses(page, limit, {
      status,
      type,
      search,
      sortBy,
      sortOrder,
    });
    return result;
  }

  /**
   * Export businesses as CSV
   */
  @Get('businesses/export')
  async exportBusinesses(
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('search') search?: string,
    @Res() res?: Response,
  ) {
    const result = await this.adminService.listAllBusinesses(1, 10000, {
      status,
      type,
      search,
    });

    const headers = [
      'Name',
      'Type',
      'Owner',
      'Status',
      'Created',
      'Orders',
      'Team Size',
    ];
    const rows = result.data.map((biz: any) => [
      biz.name || '',
      biz.type || '',
      biz.owner?.name || biz.owner?.email || '',
      biz.status || '',
      biz.createdAt ? new Date(biz.createdAt).toISOString().split('T')[0] : '',
      biz._count?.orders ?? 0,
      biz._count?.businessUsers ?? 0,
    ]);

    const csv = generateCsv(headers, rows);
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="businesses-${new Date().toISOString().split('T')[0]}.csv"`,
    });
    return res.send(csv);
  }

  /**
   * Get detailed business information
   */
  @Get('businesses/:id')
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

  /**
   * Update business details (name, description, address, contact, settings)
   */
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

  /**
   * Delete business (soft delete)
   */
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

  /**
   * Update business status (activate/suspend)
   */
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
    );
    return { message: 'Business status updated successfully', business };
  }

  /**
   * List all users with pagination and filters
   */
  @Get('users')
  async listAllUsers(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Query('banned') banned?: string,
    @Query('search') search?: string,
    @Query('role') role?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
  ) {
    const result = await this.adminService.listAllUsers(page, limit, {
      banned: banned === 'true' ? true : banned === 'false' ? false : undefined,
      search,
      role,
      sortBy,
      sortOrder,
    });
    return result;
  }

  /**
   * Export users as CSV
   */
  @Get('users/export')
  async exportUsers(
    @Query('banned') banned?: string,
    @Query('search') search?: string,
    @Query('role') role?: string,
    @Res() res?: Response,
  ) {
    const result = await this.adminService.listAllUsers(1, 10000, {
      banned: banned === 'true' ? true : banned === 'false' ? false : undefined,
      search,
      role,
    });

    const headers = [
      'Name',
      'Email',
      'Role',
      'Verified',
      'Banned',
      'Created',
      'Businesses',
      'Orders',
    ];
    const rows = result.data.map((user: any) => [
      user.name || '',
      user.email || '',
      user.role || '',
      user.emailVerified ? 'Yes' : 'No',
      user.banned ? 'Yes' : 'No',
      user.createdAt
        ? new Date(user.createdAt).toISOString().split('T')[0]
        : '',
      user._count?.businessUsers ?? 0,
      user._count?.orders ?? 0,
    ]);

    const csv = generateCsv(headers, rows);
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="users-${new Date().toISOString().split('T')[0]}.csv"`,
    });
    return res.send(csv);
  }

  /**
   * Get detailed user information
   */
  @Get('users/:id')
  async getUserDetails(@Param('id') id: string) {
    const user = await this.adminService.getUserDetails(id);
    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }
    return { user };
  }

  /**
   * Update user profile (name, email)
   */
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
   * Update user's global role
   */
  @Patch('users/:id/role')
  @HttpCode(HttpStatus.OK)
  async updateUserRole(
    @Param('id') id: string,
    @Body() dto: UpdateUserRoleDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const user = await this.adminService.updateUserGlobalRole(
      id,
      dto.role,
      this.ctx(session, req),
    );
    return { message: 'User role updated successfully', user };
  }

  /**
   * Get audit logs
   */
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
    const result = await this.adminService.getAuditLogs(page, limit, {
      userId,
      resource,
      action,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
    });
    return result;
  }

  /**
   * Export audit logs as CSV
   */
  @Get('audit-logs/export')
  async exportAuditLogs(
    @Query('userId') userId?: string,
    @Query('resource') resource?: string,
    @Query('action') action?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Res() res?: Response,
  ) {
    const result = await this.adminService.getAuditLogs(1, 10000, {
      userId,
      resource,
      action,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
    });

    const headers = [
      'Timestamp',
      'User',
      'Action',
      'Resource',
      'Business',
      'IP Address',
    ];
    const rows = result.data.map((log: any) => [
      log.createdAt ? new Date(log.createdAt).toISOString() : '',
      log.user?.email || 'System',
      log.action || '',
      log.resource || '',
      log.restaurant?.name || '',
      log.ipAddress || '',
    ]);

    const csv = generateCsv(headers, rows);
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="audit-logs-${new Date().toISOString().split('T')[0]}.csv"`,
    });
    return res.send(csv);
  }

  /**
   * Get recent activity feed for admin dashboard
   */
  @Get('activity-feed')
  async getActivityFeed(
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Query('since') since?: string,
  ) {
    const activities = await this.adminService.getActivityFeed(limit, since);
    return { activities };
  }

  /**
   * Get platform analytics
   */
  @Get('analytics')
  async getPlatformAnalytics(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    const analytics = await this.adminService.getPlatformAnalytics(
      startDate ? new Date(startDate) : undefined,
      endDate ? new Date(endDate) : undefined,
    );
    return { analytics };
  }

  /**
   * pa06: subscriptions by business, read-only (live rows unless `status`).
   */
  @Get('subscriptions')
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'planId', required: false })
  @ApiQuery({ name: 'source', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiOkResponse({ type: AdminSubscriptionListResponseDto })
  async getAllSubscriptions(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
    @Query('status') status?: string,
    @Query('planId') planId?: string,
    @Query('source') source?: string,
    @Query('search') search?: string,
  ): Promise<AdminSubscriptionListResponseDto> {
    return this.adminService.getAllSubscriptions(page, limit, {
      status,
      planId,
      source,
      search,
    });
  }

  /**
   * Export subscriptions as CSV (payer masked, MRR in rupees).
   */
  @Get('subscriptions/export')
  async exportSubscriptions(
    @Res() res: Response,
    @Query('status') status?: string,
    @Query('planId') planId?: string,
    @Query('source') source?: string,
    @Query('search') search?: string,
  ) {
    const result = await this.adminService.getAllSubscriptions(1, 10000, {
      status,
      planId,
      source,
      search,
    });

    const headers = [
      'Business',
      'Payer',
      'Plan',
      'Status',
      'Source',
      'MRR (INR)',
      'Period End',
      'Dodo Subscription',
    ];
    const rows = result.data.map((sub) => [
      sub.businessName ?? '(needs a business)',
      sub.payerEmailMasked ?? '',
      sub.plan.displayName,
      sub.status,
      sub.source,
      (sub.mrrPaise / 100).toFixed(2),
      sub.currentPeriodEnd
        ? new Date(sub.currentPeriodEnd).toISOString().split('T')[0]
        : '',
      sub.dodoSubscriptionId ?? '',
    ]);

    const csv = generateCsv(headers, rows);
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="subscriptions-${new Date().toISOString().split('T')[0]}.csv"`,
    });
    return res.send(csv);
  }

  /**
   * pa07: one subscription with billing details (GSTIN masked) and its
   * timeline. Admin billing actions are phase B (BE-PA-10).
   */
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
   * Retired until phase B (BE-PA-10, BE-PA-02): these edited only our
   * database while Dodo kept billing. They come back routed through the
   * billing service, with a reason and step-up.
   */
  @Patch('subscriptions/:id/cancel')
  @HttpCode(HttpStatus.GONE)
  retiredCancel(): never {
    this.retiredBilling();
  }

  @Patch('subscriptions/:id/extend-trial')
  @HttpCode(HttpStatus.GONE)
  retiredExtendTrial(): never {
    this.retiredBilling();
  }

  @Patch('subscriptions/:id/change-plan')
  @HttpCode(HttpStatus.GONE)
  retiredChangePlan(): never {
    this.retiredBilling();
  }

  @Post('subscriptions/bulk-action')
  @HttpCode(HttpStatus.GONE)
  retiredBulk(): never {
    this.retiredBilling();
  }

  private retiredBilling(): never {
    throw new GoneException({
      code: 'ENDPOINT_RETIRED',
      message:
        'Admin billing actions are paused until they go through Dodo (phase B).',
      details: { replacement: null },
    });
  }

  /**
   * List webhook events with pagination and filters
   */
  @Get('webhooks')
  async getWebhookEvents(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 50,
    @Query('provider') provider?: string,
    @Query('status') status?: string,
    @Query('eventType') eventType?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    const result = await this.adminService.getWebhookEvents(page, limit, {
      provider,
      status,
      eventType,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
    });
    return result;
  }

  /**
   * Get detailed webhook event information including payload
   */
  @Get('webhooks/:id')
  async getWebhookEventDetail(@Param('id') id: string) {
    const event = await this.adminService.getWebhookEventDetail(id);
    if (!event) {
      throw new NotFoundException(`Webhook event with ID ${id} not found`);
    }
    return { event };
  }

  /**
   * Retry a failed webhook event
   */
  @Post('webhooks/:id/retry')
  @HttpCode(HttpStatus.OK)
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

  // ==================== BULK ACTIONS ====================

  /**
   * Bulk action on users (ban/unban)
   */
  @Post('users/bulk-action')
  @HttpCode(HttpStatus.OK)
  async bulkUserAction(
    @Body() dto: BulkUserActionDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const result = await this.adminService.bulkUserAction(
      dto,
      this.ctx(session, req),
    );
    return { message: `Bulk user action completed`, ...result };
  }

  /**
   * Bulk action on businesses (suspend/activate)
   */
  @Post('businesses/bulk-action')
  @HttpCode(HttpStatus.OK)
  async bulkBusinessAction(
    @Body() dto: BulkBusinessActionDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const result = await this.adminService.bulkBusinessAction(
      dto,
      this.ctx(session, req),
    );
    return { message: `Bulk business action completed`, ...result };
  }

  // ==================== PLAN MANAGEMENT ====================

  /**
   * List all subscription plans (including archived/private)
   */
  @Get('plans')
  async getAllPlans() {
    const plans = await this.adminService.getAllPlans();
    return { plans };
  }

  /**
   * Get plan detail with subscriber count
   */
  @Get('plans/:id')
  async getPlanDetail(@Param('id') id: string) {
    const plan = await this.adminService.getPlanDetail(id);
    return { plan };
  }

  /**
   * Create a new subscription plan
   */
  @Post('plans')
  @HttpCode(HttpStatus.CREATED)
  async createPlan(
    @Body() dto: CreatePlanDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const plan = await this.adminService.createPlan(
      dto,
      this.ctx(session, req),
    );
    return { message: 'Plan created successfully', plan };
  }

  /**
   * Update an existing subscription plan
   */
  @Patch('plans/:id')
  @HttpCode(HttpStatus.OK)
  async updatePlan(
    @Param('id') id: string,
    @Body() dto: UpdatePlanDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const plan = await this.adminService.updatePlan(
      id,
      dto,
      this.ctx(session, req),
    );
    return { message: 'Plan updated successfully', plan };
  }

  /**
   * Toggle archive status for a plan
   */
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

  // ==================== IMPERSONATION ====================

  /**
   * Start impersonating a user (login as them for troubleshooting)
   */
  @Post('users/:id/impersonate')
  @HttpCode(HttpStatus.OK)
  async startImpersonation(
    @Param('id') targetUserId: string,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const sessionId = (session as any).session?.id || (req as any).session?.id;
    if (!sessionId) {
      throw new NotFoundException('Could not determine current session ID');
    }

    const result = await this.adminService.startImpersonation(
      session.user.id,
      sessionId,
      targetUserId,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );

    // Store admin's original session token in a separate cookie
    const currentSessionToken =
      req.cookies?.['better-auth.session_token'] ||
      req.cookies?.['__Secure-better-auth.session_token'] ||
      '';

    const isProduction = process.env.NODE_ENV === 'production';
    const cookieName = isProduction
      ? '__Secure-better-auth.session_token'
      : 'better-auth.session_token';

    // Save admin's original session token
    res.cookie('admin_session_token', currentSessionToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 1000, // 1 hour
    });

    // Set the impersonated user's session token as the auth cookie
    res.cookie(cookieName, result.sessionToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 1000, // 1 hour
    });

    this.logger.log(
      `Admin ${maskEmail(session.user.email)} started impersonating user ${maskEmail(result.targetUser.email)}`,
    );

    return { success: true, targetUser: result.targetUser };
  }

  /**
   * Stop impersonating and restore admin session.
   * Uses AllowAnonymous because during impersonation the current session
   * belongs to the target user (not super_admin). Auth is validated
   * via the admin_session_token cookie instead.
   */
  @Post('impersonate/stop')
  @AllowAnonymous()
  @HttpCode(HttpStatus.OK)
  async stopImpersonation(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const adminSessionToken = req.cookies?.['admin_session_token'];

    if (!adminSessionToken) {
      throw new NotFoundException('No impersonation session found');
    }

    const ua = req.headers['user-agent'];
    await this.adminService.stopImpersonation(adminSessionToken, {
      ipAddress: req.ip,
      userAgent: Array.isArray(ua) ? ua[0] : ua,
    });

    const isProduction = process.env.NODE_ENV === 'production';
    const cookieName = isProduction
      ? '__Secure-better-auth.session_token'
      : 'better-auth.session_token';

    // Restore admin's original session cookie
    res.cookie(cookieName, adminSessionToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 12 * 1000, // 12 hours (matching session config)
    });

    // Clear the admin_session_token cookie
    res.clearCookie('admin_session_token', {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
    });

    this.logger.log('Admin stopped impersonation session');

    return { success: true };
  }

  // ==================== SYSTEM HEALTH & REVENUE ====================

  /**
   * Get system health status
   */
  @Get('health')
  async getSystemHealth() {
    return this.adminService.getSystemHealth();
  }

  /**
   * Get revenue breakdown by payment method, refund rate, and plan
   */
  @Get('revenue-breakdown')
  async getRevenueBreakdown(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.adminService.getRevenueBreakdown(
      startDate ? new Date(startDate) : undefined,
      endDate ? new Date(endDate) : undefined,
    );
  }

  // ==================== PLATFORM SETTINGS ====================

  @Get('settings')
  async getPlatformSettings() {
    return this.adminService.getPlatformSettings();
  }

  @Patch('settings')
  async updatePlatformSettings(
    @Body() body: Record<string, string>,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.updatePlatformSettings(
      body,
      this.ctx(session, req),
    );
  }

  // ==================== DEEP USER MANAGEMENT ====================

  /**
   * Platform ban: sets `User.banned` (+ reason, optional `expiresIn` seconds),
   * revokes every session and drops cached business access. Audited.
   * Replaces the removed `POST /users/users/:userId/ban` (H1 / FE-07).
   */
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

  /** Lift a platform ban. Never changes membership status. Audited. */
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

  /** Email the user a password-reset code (email-OTP flow). Audited. */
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

  @Delete('users/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteUser(
    @Param('id') userId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.adminService.adminDeleteUser(userId, this.ctx(session, req));
  }

  // ==================== DEEP BUSINESS MANAGEMENT ====================

  @Post('businesses/:id/transfer-ownership')
  @HttpCode(HttpStatus.OK)
  async transferBusinessOwnership(
    @Param('id') businessId: string,
    @Body('newOwnerId') newOwnerId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.adminService.adminTransferOwnership(
      businessId,
      newOwnerId,
      this.ctx(session, req),
    );
  }

  @Get('businesses/:id/orders')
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

  @Get('businesses/:id/payments')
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
}
