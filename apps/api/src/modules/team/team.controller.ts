import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBody, ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { assignableRoles } from '@ocopus/domain';
import { TeamService, seesTeamPii, type TeamActor } from './team.service';
import { TeamInvitationService } from './team-invitation.service';
import { TeamClockService } from './team-clock.service';
import {
  InviteTeamMemberDto,
  UpdateTeamMemberDto,
  UpdateMemberRoleDto,
  UpdateMemberPermissionsDto,
  SuspendMemberDto,
  ClockOutDto,
  GetShiftHistoryDto,
  ListTeamMembersQueryDto,
  ListInvitationsQueryDto,
  MyShiftsQueryDto,
  CorrectClockShiftDto,
  TeamMemberListResponseDto,
  TeamMemberResponseDto,
  TeamMessageResponseDto,
  TeamLeaveResponseDto,
  TeamStatsResponseDto,
  TeamRolesResponseDto,
  TeamPermissionTreeResponseDto,
  TeamInvitationResponseDto,
  TeamInvitationListResponseDto,
  ClockShiftResponseDto,
  CurrentClockResponseDto,
  ClockHistoryResponseDto,
  OnDutyResponseDto,
} from './dto';
import {
  AllowClosingBusiness,
  AllowGraceWrites,
  AllowInactiveBusiness,
  BusinessRoles,
  CurrentBusinessUser,
  HttpCacheTTL,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
  type RequestBusinessUser,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/** The caller, as the team rules see them: who they are and what they hold. */
function actorOf(
  session: UserSession,
  membership: RequestBusinessUser,
): TeamActor {
  return {
    userId: session.user.id,
    role: membership.role,
    permissions: membership.permissions,
    businessUserId: membership.id,
  };
}

const contextOf = (req: {
  ip?: string;
  headers?: Record<string, unknown>;
}) => ({
  ipAddress: req.ip,
  userAgent: req.headers?.['user-agent'] as string | undefined,
});

const OWNERS = [
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
] as const;
const MANAGERS = [...OWNERS, USER_ROLES.MANAGER] as const;

/**
 * Team members, invitations and the time clock (PRD 11, team-brief §5–6).
 *
 * Reads are never cached server-side (BE-TEAM-09): after a suspend or role
 * change the next list read must show it. Static routes are declared before
 * `:id`.
 */
@Controller('business/:businessId/team')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
@RequireBusinessFeature('team')
export class TeamController {
  constructor(
    private readonly teamService: TeamService,
    private readonly invitations: TeamInvitationService,
    private readonly clock: TeamClockService,
  ) {}

  @Get()
  @AllowInactiveBusiness()
  @ApiOkResponse({ type: TeamMemberListResponseDto })
  async findAll(
    @Param('businessId') businessId: string,
    @Query() query: ListTeamMembersQueryDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ): Promise<TeamMemberListResponseDto> {
    const viewer = { userId: session.user.id, role: membership.role };
    const { members, total } = await this.teamService.findAll(businessId, {
      status: query.status,
      q: query.q,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
      includeEmailSearch: seesTeamPii(membership.role),
    });
    return {
      members: members.map((m) => this.teamService.present(m, viewer)),
      total,
    };
  }

  @Get('export')
  @AllowClosingBusiness()
  @ApiOkResponse({
    description: 'The team as CSV (name, email, role, status, joined).',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  @BusinessRoles(USER_ROLES.SUPER_ADMIN, ...MANAGERS)
  async exportTeam(
    @Param('businessId') businessId: string,
    @Res() res: Response,
  ) {
    const { csv, filename } = await this.teamService.exportCsv(businessId);
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    });
    return res.send(csv);
  }

  @Get('stats')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: TeamStatsResponseDto })
  async getStats(
    @Param('businessId') businessId: string,
  ): Promise<TeamStatsResponseDto> {
    return { stats: await this.teamService.getTeamStats(businessId) };
  }

  @Get('roles')
  @HttpCacheTTL(600)
  @ApiOkResponse({ type: TeamRolesResponseDto })
  getRoles(
    // Declared so the contract carries the path parameter.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    @Param('businessId') _businessId: string,
  ): TeamRolesResponseDto {
    return { roles: this.teamService.getRolesInfo() };
  }

  /** The permission tree in the business's words (BE-TEAM-03: franchise owners too). */
  @Get('permissions')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: TeamPermissionTreeResponseDto })
  async getPermissionTree(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ): Promise<TeamPermissionTreeResponseDto> {
    const tree = await this.teamService.getPermissionTree(businessId);
    return { ...tree, assignableRoles: assignableRoles(membership.role) };
  }

  // ==================== INVITATIONS ====================

  @Get('invitations')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: TeamInvitationListResponseDto })
  listInvitations(
    @Param('businessId') businessId: string,
    @Query() query: ListInvitationsQueryDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ): Promise<TeamInvitationListResponseDto> {
    return this.invitations.list(
      businessId,
      actorOf(session, membership),
      query.status ?? 'pending',
    );
  }

  /**
   * Invite by email (BE-TEAM-06/-07). New and existing accounts both get an
   * accept link; nobody is added here, and the response is the same either way.
   */
  @Post('invite')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @Throttle({ medium: { ttl: 60000, limit: 20 } })
  @ApiOkResponse({ type: TeamInvitationResponseDto })
  async invite(
    @Param('businessId') businessId: string,
    @Body() dto: InviteTeamMemberDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamInvitationResponseDto> {
    const invitation = await this.invitations.create(
      businessId,
      dto,
      actorOf(session, membership),
      contextOf(req),
    );
    return { message: 'Invitation sent', invitation };
  }

  @Post('invitations/:invitationId/resend')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @Throttle({ medium: { ttl: 60000, limit: 10 } })
  @ApiOkResponse({ type: TeamInvitationResponseDto })
  async resendInvitation(
    @Param('businessId') businessId: string,
    @Param('invitationId') invitationId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamInvitationResponseDto> {
    const invitation = await this.invitations.resend(
      businessId,
      invitationId,
      actorOf(session, membership),
      contextOf(req),
    );
    return { message: 'Invitation sent again', invitation };
  }

  @Delete('invitations/:invitationId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: TeamInvitationResponseDto })
  async cancelInvitation(
    @Param('businessId') businessId: string,
    @Param('invitationId') invitationId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamInvitationResponseDto> {
    const invitation = await this.invitations.cancel(
      businessId,
      invitationId,
      actorOf(session, membership),
      contextOf(req),
    );
    return { message: 'Invitation cancelled', invitation };
  }

  // ==================== LEAVE ====================

  /** Any member leaves the business (BE-TEAM-10); not the last active owner. */
  @Post('me/leave')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: TeamLeaveResponseDto })
  async leave(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamLeaveResponseDto> {
    await this.teamService.leave(
      businessId,
      actorOf(session, membership),
      contextOf(req),
    );
    return { left: true };
  }

  // ==================== TIME CLOCK ====================

  /**
   * Clock in (BE-TEAM-12). Works in grace read-only: attendance isn't a paid
   * write. Pricing v3 §3.7: `attendance` (GROWTH, plan-only); once the plan
   * no longer grants it nobody starts a new shift here.
   */
  @Post('shifts/clock-in')
  @RequireBusinessFeature('attendance')
  @HttpCode(HttpStatus.OK)
  @AllowGraceWrites()
  @Throttle({ short: { ttl: 1000, limit: 3 } })
  @ApiOkResponse({ type: ClockShiftResponseDto })
  async clockIn(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<ClockShiftResponseDto> {
    const shift = await this.clock.clockIn(
      businessId,
      actorOf(session, membership),
      contextOf(req),
    );
    return { message: 'Clocked in', shift };
  }

  /**
   * Clock out. Pricing v3 §3.7: `attendance`, but still allowed while the
   * grace window is open after the plan lapsed, so a downgrade never leaves
   * anyone clocked in.
   */
  @Post('shifts/clock-out')
  @RequireBusinessFeature('attendance')
  @AllowGraceWrites({ afterLapse: true })
  @HttpCode(HttpStatus.OK)
  @ApiBody({ type: ClockOutDto, required: false })
  @Throttle({ short: { ttl: 1000, limit: 3 } })
  @ApiOkResponse({ type: ClockShiftResponseDto })
  async clockOut(
    @Param('businessId') businessId: string,
    @Body() dto: ClockOutDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<ClockShiftResponseDto> {
    const shift = await this.clock.clockOut(
      businessId,
      actorOf(session, membership),
      dto.notes,
      contextOf(req),
    );
    return { message: 'Clocked out', shift };
  }

  @Get('shifts/current')
  @ApiOkResponse({ type: CurrentClockResponseDto })
  getCurrentShift(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ): Promise<CurrentClockResponseDto> {
    return this.clock.getCurrent(businessId, actorOf(session, membership));
  }

  /** The caller's own recent clock entries. */
  @Get('shifts/mine')
  @ApiOkResponse({ type: ClockHistoryResponseDto })
  getMyShifts(
    @Param('businessId') businessId: string,
    @Query() query: MyShiftsQueryDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ): Promise<ClockHistoryResponseDto> {
    return this.clock.getMine(
      businessId,
      actorOf(session, membership),
      query.limit ?? 5,
    );
  }

  /** Who is on duty now (BE-TEAM-13). */
  @Get('shifts/active')
  @BusinessRoles(USER_ROLES.SUPER_ADMIN, ...MANAGERS)
  @ApiOkResponse({ type: OnDutyResponseDto })
  getActiveShifts(
    @Param('businessId') businessId: string,
  ): Promise<OnDutyResponseDto> {
    return this.clock.getActive(businessId);
  }

  /** Attendance history by business-day bounds and member (BE-TEAM-14). */
  @Get('shifts/history')
  @BusinessRoles(USER_ROLES.SUPER_ADMIN, ...MANAGERS)
  @ApiOkResponse({ type: ClockHistoryResponseDto })
  getShiftHistory(
    @Param('businessId') businessId: string,
    @Query() query: GetShiftHistoryDto,
  ): Promise<ClockHistoryResponseDto> {
    return this.clock.getHistory(businessId, query);
  }

  /** A manager corrects a clock entry, with a reason (BE-TEAM-15). */
  @Patch('shifts/:shiftId')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: ClockShiftResponseDto })
  async correctShift(
    @Param('businessId') businessId: string,
    @Param('shiftId') shiftId: string,
    @Body() dto: CorrectClockShiftDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<ClockShiftResponseDto> {
    const shift = await this.clock.correct(
      businessId,
      shiftId,
      dto,
      actorOf(session, membership),
      contextOf(req),
    );
    return { message: 'Clock entry corrected', shift };
  }

  // ==================== MEMBERS ====================

  @Get(':id')
  @AllowInactiveBusiness()
  @ApiOkResponse({ type: TeamMemberResponseDto })
  async findById(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ): Promise<TeamMemberResponseDto> {
    const member = await this.teamService.getMemberView(businessId, id, {
      userId: session.user.id,
      role: membership.role,
    });
    return { member };
  }

  /** The manager path: staff and accountant rows only (owners use the routes below). */
  @Patch(':id')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: TeamMemberResponseDto })
  async update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateTeamMemberDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamMemberResponseDto> {
    const member = await this.teamService.update(
      businessId,
      id,
      dto,
      actorOf(session, membership),
      contextOf(req),
    );
    return {
      message: 'Team member updated',
      member: this.view(member, session, membership),
    };
  }

  @Patch(':id/role')
  @BusinessRoles(...OWNERS)
  @ApiOkResponse({ type: TeamMemberResponseDto })
  async updateRole(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateMemberRoleDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamMemberResponseDto> {
    const member = await this.teamService.updateRole(
      businessId,
      id,
      dto,
      actorOf(session, membership),
      contextOf(req),
    );
    return {
      message: 'Role updated',
      member: this.view(member, session, membership),
    };
  }

  @Patch(':id/permissions')
  @BusinessRoles(...OWNERS)
  @ApiOkResponse({ type: TeamMemberResponseDto })
  async updatePermissions(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateMemberPermissionsDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamMemberResponseDto> {
    const member = await this.teamService.updatePermissions(
      businessId,
      id,
      dto,
      actorOf(session, membership),
      contextOf(req),
    );
    return {
      message: 'Access updated',
      member: this.view(member, session, membership),
    };
  }

  @Post(':id/suspend')
  @AllowInactiveBusiness()
  @HttpCode(HttpStatus.OK)
  @ApiBody({ type: SuspendMemberDto, required: false })
  @BusinessRoles(...OWNERS)
  @ApiOkResponse({ type: TeamMemberResponseDto })
  async suspend(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: SuspendMemberDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamMemberResponseDto> {
    const member = await this.teamService.suspend(
      businessId,
      id,
      actorOf(session, membership),
      dto.reason,
      contextOf(req),
    );
    return {
      message: 'Team member suspended',
      member: this.view(member, session, membership),
    };
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...OWNERS)
  @ApiOkResponse({ type: TeamMemberResponseDto })
  async reactivate(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamMemberResponseDto> {
    const member = await this.teamService.reactivate(
      businessId,
      id,
      actorOf(session, membership),
      contextOf(req),
    );
    return {
      message: 'Team member reactivated',
      member: this.view(member, session, membership),
    };
  }

  /** Remove: soft, keeps history, cancels future shifts (BE-TEAM-11, D11). */
  @Delete(':id')
  @AllowInactiveBusiness()
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...OWNERS)
  @ApiOkResponse({ type: TeamMessageResponseDto })
  async remove(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<TeamMessageResponseDto> {
    await this.teamService.remove(
      businessId,
      id,
      actorOf(session, membership),
      contextOf(req),
    );
    return { message: 'Team member removed' };
  }

  private view(
    member: Parameters<TeamService['present']>[0],
    session: UserSession,
    membership: RequestBusinessUser,
  ) {
    return this.teamService.present(member, {
      userId: session.user.id,
      role: membership.role,
    });
  }
}
