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
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { TeamService } from './team.service';
import {
  InviteTeamMemberDto,
  AddExistingUserDto,
  UpdateTeamMemberDto,
  UpdateMemberRoleDto,
  UpdateMemberPermissionsDto,
  SuspendMemberDto,
  ClockOutDto,
  GetShiftHistoryDto,
} from './dto';
import {
  AllowInactiveBusiness,
  BusinessRoles,
  CurrentBusinessUser,
  generateCsv,
  HttpCacheTTL,
  RequireBusinessFeature,
  Sanitize,
  clampPagination,
  UserSession,
  type RequestBusinessUser,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { TeamMemberStatus } from './interfaces';
import type { TeamActor } from './team.service';

/** The caller, as the team rules see them: who they are and what they hold. */
function actorOf(
  session: UserSession,
  membership: RequestBusinessUser,
): TeamActor {
  return {
    userId: session.user.id,
    role: membership.role,
    permissions: membership.permissions,
  };
}

@Controller('business/:businessId/team')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
@RequireBusinessFeature('team')
export class TeamController {
  private readonly logger = new Logger(TeamController.name);

  constructor(private teamService: TeamService) {}

  @Get()
  @AllowInactiveBusiness()
  @HttpCacheTTL(60)
  async findAll(
    @Param('businessId') businessId: string,
    @Query('status') status: TeamMemberStatus | undefined,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Session() session?: UserSession,
  ) {
    const pagination = clampPagination(limit, offset);

    if (status) {
      const result = await this.teamService.findByStatus(
        businessId,
        status,
        pagination.limit,
        pagination.offset,
      );
      return result;
    }

    const result = await this.teamService.findAll(
      businessId,
      pagination.limit,
      pagination.offset,
    );
    return result;
  }

  @Get('export')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async exportTeam(
    @Param('businessId') businessId: string,
    @Res() res?: Response,
  ) {
    const result = await this.teamService.findAll(businessId, 10000, 0);
    const members = result.members || [];

    const headers = ['Name', 'Email', 'Role', 'Status', 'Joined Date'];
    const rows = members.map((m: any) => [
      m.user?.name || '',
      m.user?.email || '',
      m.role || '',
      m.status || '',
      m.joinedAt ? new Date(m.joinedAt).toISOString().split('T')[0] : '',
    ]);

    const csv = generateCsv(headers, rows);
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="team-${new Date().toISOString().split('T')[0]}.csv"`,
    });
    return res.send(csv);
  }

  @Get('stats')
  @HttpCacheTTL(30)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async getStats(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const stats = await this.teamService.getTeamStats(businessId);
    return { stats };
  }

  @Get('roles')
  @HttpCacheTTL(600)
  async getRoles(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const roles = this.teamService.getRolesInfo();
    return { roles };
  }

  @Get('permissions')
  @HttpCacheTTL(300)
  @BusinessRoles(USER_ROLES.RESTAURANT_OWNER, USER_ROLES.MANAGER)
  async getPermissionTree(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    return this.teamService.getPermissionTree(businessId);
  }

  @Get(':id')
  async findById(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    const member = await this.teamService.findByIdOrFail(businessId, id);
    return { member };
  }

  @Post('invite')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async invite(
    @Param('businessId') businessId: string,
    @Body() dto: InviteTeamMemberDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ) {
    const result = await this.teamService.inviteByEmail(
      businessId,
      dto,
      actorOf(session, membership),
      { ipAddress: req.ip, userAgent: req.headers['user-agent'] },
    );

    return {
      message:
        result.invitation.status === 'added'
          ? 'User added to team successfully'
          : 'Invitation sent successfully',
      ...result,
    };
  }

  @Post('add')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async addExistingUser(
    @Param('businessId') businessId: string,
    @Body() dto: AddExistingUserDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ) {
    const member = await this.teamService.addExistingUser(
      businessId,
      dto,
      actorOf(session, membership),
      { ipAddress: req.ip, userAgent: req.headers['user-agent'] },
    );

    return {
      message: 'Team member added successfully',
      member,
    };
  }

  @Patch(':id')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateTeamMemberDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    const member = await this.teamService.update(
      businessId,
      id,
      dto,
      actorOf(session, membership),
    );

    return {
      message: 'Team member updated successfully',
      member,
    };
  }

  @Patch(':id/role')
  @BusinessRoles(USER_ROLES.RESTAURANT_OWNER, USER_ROLES.FRANCHISE_OWNER)
  async updateRole(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateMemberRoleDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    const member = await this.teamService.updateRole(
      businessId,
      id,
      dto,
      actorOf(session, membership),
    );

    return {
      message: 'Role updated successfully',
      member,
    };
  }

  @Patch(':id/permissions')
  @BusinessRoles(USER_ROLES.RESTAURANT_OWNER, USER_ROLES.FRANCHISE_OWNER)
  async updatePermissions(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateMemberPermissionsDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    const member = await this.teamService.updatePermissions(
      businessId,
      id,
      dto,
      actorOf(session, membership),
    );

    return {
      message: 'Permissions updated successfully',
      member,
    };
  }

  @Post(':id/suspend')
  @AllowInactiveBusiness()
  @BusinessRoles(USER_ROLES.RESTAURANT_OWNER, USER_ROLES.FRANCHISE_OWNER)
  async suspend(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: SuspendMemberDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    const member = await this.teamService.suspend(
      businessId,
      id,
      actorOf(session, membership),
      dto.reason,
    );

    return {
      message: 'Team member suspended',
      member,
    };
  }

  @Post(':id/reactivate')
  @BusinessRoles(USER_ROLES.RESTAURANT_OWNER, USER_ROLES.FRANCHISE_OWNER)
  async reactivate(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    const member = await this.teamService.reactivate(
      businessId,
      id,
      actorOf(session, membership),
    );

    return {
      message: 'Team member reactivated',
      member,
    };
  }

  @Delete(':id')
  @AllowInactiveBusiness()
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(USER_ROLES.RESTAURANT_OWNER, USER_ROLES.FRANCHISE_OWNER)
  async remove(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    await this.teamService.remove(businessId, id, actorOf(session, membership));

    return {
      message: 'Team member removed successfully',
    };
  }

  // ==================== SHIFT ENDPOINTS ====================

  @Post('shifts/clock-in')
  async clockIn(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const shift = await this.teamService.clockIn(businessId, session.user.id);
    return { message: 'Clocked in successfully', shift };
  }

  @Post('shifts/clock-out')
  async clockOut(
    @Param('businessId') businessId: string,
    @Body() dto: ClockOutDto,
    @Session() session: UserSession,
  ) {
    const shift = await this.teamService.clockOut(
      businessId,
      session.user.id,
      dto.notes,
    );
    return { message: 'Clocked out successfully', shift };
  }

  @Get('shifts/current')
  async getCurrentShift(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const shift = await this.teamService.getCurrentShift(
      businessId,
      session.user.id,
    );
    return { shift };
  }

  @Get('shifts/history')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getShiftHistory(
    @Param('businessId') businessId: string,
    @Query() query: GetShiftHistoryDto,
    @Session() session: UserSession,
  ) {
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const offset = Math.max(0, Number(query.offset) || 0);
    const result = await this.teamService.getShiftHistory(
      businessId,
      query.userId,
      limit,
      offset,
    );
    return result;
  }
}
