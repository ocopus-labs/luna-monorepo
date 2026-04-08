import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Param,
  Query,
  Req,
  Logger,
  UsePipes,
  ValidationPipe,
  BadRequestException,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { ScheduleService } from './schedule.service';
import {
  CreateShiftTemplateDto,
  CreateShiftDto,
  BulkCreateShiftsDto,
  CreateLeaveRequestDto,
} from './dto';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/schedule')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
@RequireBusinessFeature('scheduling')
export class ScheduleController {
  private readonly logger = new Logger(ScheduleController.name);

  constructor(private scheduleService: ScheduleService) {}

  // ============ SHIFT TEMPLATE ENDPOINTS ============

  @Post('templates')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async createTemplate(
    @Param('businessId') businessId: string,
    @Body() dto: CreateShiftTemplateDto,
    @Session() session: UserSession,
  ) {
    const template = await this.scheduleService.createShiftTemplate(
      businessId,
      dto,
      session.user.id,
    );

    return {
      message: 'Shift template created successfully',
      template,
    };
  }

  @Get('templates')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getTemplates(@Param('businessId') businessId: string) {
    const templates = await this.scheduleService.getShiftTemplates(businessId);
    return { templates };
  }

  // ============ SHIFT ENDPOINTS ============

  @Post('shifts')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async createShift(
    @Param('businessId') businessId: string,
    @Body() dto: CreateShiftDto,
    @Session() session: UserSession,
  ) {
    const shift = await this.scheduleService.createShift(
      businessId,
      dto,
      session.user.id,
    );

    return {
      message: 'Shift created successfully',
      shift,
    };
  }

  @Post('shifts/bulk')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async bulkCreateShifts(
    @Param('businessId') businessId: string,
    @Body() dto: BulkCreateShiftsDto,
    @Session() session: UserSession,
  ) {
    const result = await this.scheduleService.bulkCreateShifts(
      businessId,
      dto.shifts,
      session.user.id,
    );

    return {
      message: `${result.created.length} shifts created, ${result.errors.length} failed`,
      ...result,
    };
  }

  @Get('roster')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getRoster(
    @Param('businessId') businessId: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    if (!startDate || !endDate) {
      throw new BadRequestException(
        'startDate and endDate query parameters are required',
      );
    }

    const roster = await this.scheduleService.getRoster(
      businessId,
      new Date(startDate),
      new Date(endDate),
    );

    return { roster };
  }

  @Get('conflicts')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async checkConflicts(
    @Param('businessId') businessId: string,
    @Query('businessUserId') businessUserId: string,
    @Query('date') date: string,
    @Query('startTime') startTime: string,
    @Query('endTime') endTime: string,
    @Query('excludeShiftId') excludeShiftId?: string,
  ) {
    if (!businessUserId || !date || !startTime || !endTime) {
      throw new BadRequestException(
        'businessUserId, date, startTime, and endTime query parameters are required',
      );
    }

    const conflicts = await this.scheduleService.detectConflicts(
      businessId,
      businessUserId,
      new Date(date),
      startTime,
      endTime,
      excludeShiftId,
    );

    return {
      hasConflicts: conflicts.length > 0,
      conflicts,
    };
  }

  // ============ LEAVE REQUEST ENDPOINTS ============

  @Post('leave-requests')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async createLeaveRequest(
    @Param('businessId') businessId: string,
    @Body() dto: CreateLeaveRequestDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const businessUserId = req.businessUser?.id;
    if (!businessUserId) {
      throw new BadRequestException('Business user context not found');
    }

    const leaveRequest = await this.scheduleService.createLeaveRequest(
      businessId,
      businessUserId,
      dto,
    );

    return {
      message: 'Leave request submitted successfully',
      leaveRequest,
    };
  }

  @Get('leave-requests')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getLeaveRequests(
    @Param('businessId') businessId: string,
    @Query('status') status: string | undefined,
    @Query('startDate') startDate: string | undefined,
    @Query('endDate') endDate: string | undefined,
    @Req() req: any,
  ) {
    const isManager = [
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.FRANCHISE_OWNER,
      USER_ROLES.MANAGER,
    ].includes(req.businessUser?.role);

    // STAFF sees only their own, MANAGER+ sees all
    const options: any = {};
    if (!isManager) {
      options.businessUserId = req.businessUser?.id;
    }
    if (status) options.status = status;
    if (startDate) options.startDate = new Date(startDate);
    if (endDate) options.endDate = new Date(endDate);

    const leaveRequests = await this.scheduleService.getLeaveRequests(
      businessId,
      options,
    );

    return { leaveRequests };
  }

  @Patch('leave-requests/:id/approve')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async approveLeaveRequest(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    const leaveRequest = await this.scheduleService.approveLeaveRequest(
      id,
      businessId,
      session.user.id,
    );

    return {
      message: 'Leave request approved',
      leaveRequest,
    };
  }

  @Patch('leave-requests/:id/reject')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async rejectLeaveRequest(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    const leaveRequest = await this.scheduleService.rejectLeaveRequest(
      id,
      businessId,
      session.user.id,
    );

    return {
      message: 'Leave request rejected',
      leaveRequest,
    };
  }

  // ============ OVERTIME REPORT ============

  @Get('overtime')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async getOvertimeReport(
    @Param('businessId') businessId: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    if (!startDate || !endDate) {
      throw new BadRequestException(
        'startDate and endDate query parameters are required',
      );
    }

    const report = await this.scheduleService.getOvertimeReport(
      businessId,
      new Date(startDate),
      new Date(endDate),
    );

    return { report };
  }
}
