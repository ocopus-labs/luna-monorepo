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
  HttpCode,
  HttpStatus,
  UsePipes,
  ValidationPipe,
  BadRequestException,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { ScheduleService, parseDateKey } from './schedule.service';
import {
  CreateShiftTemplateDto,
  UpdateShiftTemplateDto,
  CreateShiftDto,
  UpdateShiftDto,
  BulkCreateShiftsDto,
  CreateLeaveRequestDto,
  LeaveRequestQueryDto,
  ScheduleRangeQueryDto,
  ShiftConflictQueryDto,
  SCHEDULE_RANGE_MAX_DAYS,
  BulkShiftResultDto,
  ConflictCheckResponseDto,
  LeaveRequestListResponseDto,
  LeaveRequestResponseDto,
  OvertimeReportResponseDto,
  RosterResponseDto,
  ScheduleShiftResponseDto,
  ShiftTemplateDeletedResponseDto,
  ShiftTemplateListResponseDto,
  ShiftTemplateResponseDto,
} from './dto';
import {
  BusinessRoles,
  CurrentBusinessUser,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

const MANAGERS = [
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;
const ROSTER_READERS = [...MANAGERS, USER_ROLES.STAFF] as const;

/** The bits of the request an audit row records. */
interface AuditRequest {
  ip?: string;
  headers?: Record<string, unknown>;
}

const contextOf = (req?: AuditRequest) => ({
  ipAddress: req?.ip,
  userAgent: req?.headers?.['user-agent'] as string | undefined,
});

/** `startDate`..`endDate` as dates, end ≥ start, at most 42 days (BE-TEAM-24). */
export function parseRange(query: ScheduleRangeQueryDto): {
  start: Date;
  end: Date;
} {
  const start = parseDateKey(query.startDate, 'startDate');
  const end = parseDateKey(query.endDate, 'endDate');
  if (end < start) {
    throw new BadRequestException('endDate must be on or after startDate');
  }
  if (
    (end.getTime() - start.getTime()) / DAY_MS + 1 >
    SCHEDULE_RANGE_MAX_DAYS
  ) {
    throw new BadRequestException(
      `The range can be at most ${SCHEDULE_RANGE_MAX_DAYS} days`,
    );
  }
  return { start, end };
}

@Controller('business/:businessId/schedule')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
@RequireBusinessFeature('scheduling')
export class ScheduleController {
  constructor(private scheduleService: ScheduleService) {}

  // ============ SHIFT TEMPLATE ENDPOINTS ============

  @Post('templates')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ShiftTemplateResponseDto })
  @BusinessRoles(...MANAGERS)
  async createTemplate(
    @Param('businessId') businessId: string,
    @Body() dto: CreateShiftTemplateDto,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<ShiftTemplateResponseDto> {
    const template = await this.scheduleService.createShiftTemplate(
      businessId,
      dto,
      session.user.id,
      contextOf(req),
    );
    return { message: 'Shift template created successfully', template };
  }

  @Get('templates')
  @ApiOkResponse({ type: ShiftTemplateListResponseDto })
  @BusinessRoles(...ROSTER_READERS)
  async getTemplates(
    @Param('businessId') businessId: string,
  ): Promise<ShiftTemplateListResponseDto> {
    const templates = await this.scheduleService.getShiftTemplates(businessId);
    return { templates };
  }

  @Patch('templates/:id')
  @ApiOkResponse({ type: ShiftTemplateResponseDto })
  @BusinessRoles(...MANAGERS)
  async updateTemplate(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateShiftTemplateDto,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<ShiftTemplateResponseDto> {
    const template = await this.scheduleService.updateShiftTemplate(
      businessId,
      id,
      dto,
      session.user.id,
      contextOf(req),
    );
    return { message: 'Shift template updated', template };
  }

  /** Deletes the template; shifts that used it keep their times (unlinked). */
  @Delete('templates/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ShiftTemplateDeletedResponseDto })
  @BusinessRoles(...MANAGERS)
  async deleteTemplate(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<ShiftTemplateDeletedResponseDto> {
    const { unlinkedShifts } = await this.scheduleService.deleteShiftTemplate(
      businessId,
      id,
      session.user.id,
      contextOf(req),
    );
    return { message: 'Shift template deleted', unlinkedShifts };
  }

  // ============ SHIFT ENDPOINTS ============

  @Post('shifts')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ScheduleShiftResponseDto })
  @BusinessRoles(...MANAGERS)
  async createShift(
    @Param('businessId') businessId: string,
    @Body() dto: CreateShiftDto,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<ScheduleShiftResponseDto> {
    const shift = await this.scheduleService.createShift(
      businessId,
      dto,
      session.user.id,
      contextOf(req),
    );
    return { message: 'Shift created successfully', shift };
  }

  @Post('shifts/bulk')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BulkShiftResultDto })
  @BusinessRoles(...MANAGERS)
  async bulkCreateShifts(
    @Param('businessId') businessId: string,
    @Body() dto: BulkCreateShiftsDto,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<BulkShiftResultDto> {
    const result = await this.scheduleService.bulkCreateShifts(
      businessId,
      dto.shifts,
      session.user.id,
      contextOf(req),
    );
    return {
      message: `${result.created.length} shifts created, ${result.errors.length} failed`,
      ...result,
    };
  }

  @Patch('shifts/:id')
  @ApiOkResponse({ type: ScheduleShiftResponseDto })
  @BusinessRoles(...MANAGERS)
  async updateShift(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateShiftDto,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<ScheduleShiftResponseDto> {
    const shift = await this.scheduleService.updateShift(
      businessId,
      id,
      dto,
      session.user.id,
      contextOf(req),
    );
    return { message: 'Shift updated', shift };
  }

  /** Cancels the shift (kept with `status: 'cancelled'`); twice → 409 SHIFT_NOT_EDITABLE. */
  @Delete('shifts/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ScheduleShiftResponseDto })
  @BusinessRoles(...MANAGERS)
  async cancelShift(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<ScheduleShiftResponseDto> {
    const shift = await this.scheduleService.cancelShift(
      businessId,
      id,
      session.user.id,
      contextOf(req),
    );
    return { message: 'Shift cancelled', shift };
  }

  @Get('roster')
  @ApiOkResponse({ type: RosterResponseDto })
  @BusinessRoles(...ROSTER_READERS)
  async getRoster(
    @Param('businessId') businessId: string,
    @Query() query: ScheduleRangeQueryDto,
    @CurrentBusinessUser() member: RequestBusinessUser,
  ): Promise<RosterResponseDto> {
    const { start, end } = parseRange(query);
    const roster = await this.scheduleService.getRoster(
      businessId,
      start,
      end,
      {
        businessUserId: member?.id,
        seesAllNotes: (MANAGERS as readonly string[]).includes(member?.role),
      },
    );
    return { roster };
  }

  @Get('conflicts')
  @ApiOkResponse({ type: ConflictCheckResponseDto })
  @BusinessRoles(...MANAGERS)
  async checkConflicts(
    @Param('businessId') businessId: string,
    @Query() query: ShiftConflictQueryDto,
  ): Promise<ConflictCheckResponseDto> {
    const conflicts = await this.scheduleService.detectConflicts(
      businessId,
      query.businessUserId,
      parseDateKey(query.date),
      query.startTime,
      query.endTime,
      query.excludeShiftId,
    );
    return { hasConflicts: conflicts.length > 0, conflicts };
  }

  // ============ LEAVE REQUEST ENDPOINTS ============

  @Post('leave-requests')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: LeaveRequestResponseDto })
  @BusinessRoles(...ROSTER_READERS)
  async createLeaveRequest(
    @Param('businessId') businessId: string,
    @Body() dto: CreateLeaveRequestDto,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Session() session?: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<LeaveRequestResponseDto> {
    // Reachable only via the franchise fallback, which resolves access through
    // `FranchiseUser` and so has no membership row here. Leave is filed against
    // a specific location's roster, so there is nothing to attach it to.
    if (!member.id) {
      throw new BadRequestException(
        'Leave is recorded against a membership of this location. A franchise owner has none here — file it from the location the person works at.',
      );
    }

    const leaveRequest = await this.scheduleService.createLeaveRequest(
      businessId,
      member.id,
      dto,
      session?.user.id,
      contextOf(req),
    );
    return { message: 'Leave request submitted successfully', leaveRequest };
  }

  @Get('leave-requests')
  @ApiOkResponse({ type: LeaveRequestListResponseDto })
  @BusinessRoles(...ROSTER_READERS)
  async getLeaveRequests(
    @Param('businessId') businessId: string,
    @Query() query: LeaveRequestQueryDto,
    @CurrentBusinessUser() member: RequestBusinessUser,
  ): Promise<LeaveRequestListResponseDto> {
    const isManager = (MANAGERS as readonly string[]).includes(member.role);

    // STAFF sees only their own, MANAGER+ sees all.
    const options: {
      businessUserId?: string;
      status?: string;
      startDate?: Date;
      endDate?: Date;
    } = {};
    if (!isManager) {
      // Fail closed. `getLeaveRequests` drops the filter on a falsy value, so
      // an unresolved id here handed every staff member the whole business's
      // leave history — including the reasons people gave for taking it.
      if (!member.id) {
        throw new BadRequestException(
          'Could not resolve your membership of this business.',
        );
      }
      options.businessUserId = member.id;
    }
    if (query?.status) options.status = query.status;
    if (query?.startDate) {
      options.startDate = parseDateKey(query.startDate, 'startDate');
    }
    if (query?.endDate) {
      options.endDate = parseDateKey(query.endDate, 'endDate');
    }

    const leaveRequests = await this.scheduleService.getLeaveRequests(
      businessId,
      options,
    );
    return { leaveRequests };
  }

  @Patch('leave-requests/:id/approve')
  @ApiOkResponse({ type: LeaveRequestResponseDto })
  @BusinessRoles(...MANAGERS)
  async approveLeaveRequest(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<LeaveRequestResponseDto> {
    const leaveRequest = await this.scheduleService.approveLeaveRequest(
      id,
      businessId,
      session.user.id,
      contextOf(req),
    );
    return { message: 'Leave request approved', leaveRequest };
  }

  @Patch('leave-requests/:id/reject')
  @ApiOkResponse({ type: LeaveRequestResponseDto })
  @BusinessRoles(...MANAGERS)
  async rejectLeaveRequest(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<LeaveRequestResponseDto> {
    const leaveRequest = await this.scheduleService.rejectLeaveRequest(
      id,
      businessId,
      session.user.id,
      contextOf(req),
    );
    return { message: 'Leave request rejected', leaveRequest };
  }

  /** The requester withdraws their own pending request. */
  @Patch('leave-requests/:id/cancel')
  @ApiOkResponse({ type: LeaveRequestResponseDto })
  @BusinessRoles(...ROSTER_READERS)
  async cancelLeaveRequest(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Session() session: UserSession,
    @Req() req?: AuditRequest,
  ): Promise<LeaveRequestResponseDto> {
    if (!member.id) {
      throw new BadRequestException(
        'Leave belongs to a membership of this location; you have none here.',
      );
    }
    const leaveRequest = await this.scheduleService.cancelLeaveRequest(
      id,
      businessId,
      member.id,
      session.user.id,
      contextOf(req),
    );
    return { message: 'Leave request cancelled', leaveRequest };
  }

  // ============ OVERTIME REPORT ============

  @Get('overtime')
  @ApiOkResponse({ type: OvertimeReportResponseDto })
  @BusinessRoles(...MANAGERS)
  async getOvertimeReport(
    @Param('businessId') businessId: string,
    @Query() query: ScheduleRangeQueryDto,
  ): Promise<OvertimeReportResponseDto> {
    const { start, end } = parseRange(query);
    const report = await this.scheduleService.getOvertimeReport(
      businessId,
      start,
      end,
    );
    return { report };
  }
}
