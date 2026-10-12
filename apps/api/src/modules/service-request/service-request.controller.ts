import { ApiOkResponse } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Session,
  type UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { SERVICE_REQUEST_LIMITS } from '@ocopus/domain';
import {
  ServiceRequestService,
  parseStatusFilter,
} from './service-request.service';
import {
  ListServiceRequestsQueryDto,
  MuteTableCallsDto,
  ServiceRequestSpamResponseDto,
  StaffServiceRequestResponseDto,
  StaffServiceRequestsResponseDto,
  TableCallsMuteResponseDto,
} from './dto';

/** Floor staff: everyone who serves tables. ACCOUNTANT never (D-WC-3). */
const FLOOR = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;

/** Mute a table and "Mark as prank": MANAGER+ (D-WC-3). */
const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/**
 * Staff side of "call staff" (restroiq-gaps-brief §2, WC-02): the live calls
 * for the toast, the floor and the POS sheet; On my way, Done, prank, and the
 * per-table mute. Gated on `qr-ordering` (D-WC-8), like the QR itself.
 */
@Controller('business/:businessId')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@RequireBusinessFeature('qr-ordering')
export class ServiceRequestController {
  constructor(private readonly service: ServiceRequestService) {}

  /** Live calls (`?status=open,acknowledged` by default) and muted tables. */
  @Get('service-requests')
  @BusinessRoles(...FLOOR)
  @ApiOkResponse({ type: StaffServiceRequestsResponseDto })
  list(
    @Param('businessId') businessId: string,
    @Query() query: ListServiceRequestsQueryDto,
  ) {
    return this.service.listForStaff(
      businessId,
      parseStatusFilter(query.status),
    );
  }

  /**
   * "On my way". 409 `SERVICE_REQUEST_ALREADY_TAKEN` (with `ackByName`) when
   * someone else was first; 409 `SERVICE_REQUEST_CLOSED` once cancelled or
   * expired.
   */
  @Post('service-requests/:requestId/acknowledge')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...FLOOR)
  @ApiOkResponse({ type: StaffServiceRequestResponseDto })
  acknowledge(
    @Param('businessId') businessId: string,
    @Param('requestId') requestId: string,
    @Session() session: UserSession,
  ) {
    return this.service.acknowledge(businessId, requestId, session.user.id);
  }

  /** "Done". Idempotent on a resolved call. */
  @Post('service-requests/:requestId/resolve')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...FLOOR)
  @ApiOkResponse({ type: StaffServiceRequestResponseDto })
  resolve(
    @Param('businessId') businessId: string,
    @Param('requestId') requestId: string,
    @Session() session: UserSession,
  ) {
    return this.service.resolve(businessId, requestId, session.user.id);
  }

  /** "Mark as prank": resolves it and blocks the device for 30 days. */
  @Post('service-requests/:requestId/spam')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: ServiceRequestSpamResponseDto })
  spam(
    @Param('businessId') businessId: string,
    @Param('requestId') requestId: string,
    @Session() session: UserSession,
  ) {
    return this.service.markSpam(businessId, requestId, session.user.id);
  }

  /** Mute calls from a table (`{minutes}`, 30 by default); clears its live calls. */
  @Post('tables/:tableId/calls/mute')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: TableCallsMuteResponseDto })
  mute(
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
    @Body() dto: MuteTableCallsDto,
    @Session() session: UserSession,
  ) {
    return this.service.muteTable(
      businessId,
      tableId,
      dto.minutes ?? SERVICE_REQUEST_LIMITS.muteMinutesDefault,
      session.user.id,
    );
  }

  @Delete('tables/:tableId/calls/mute')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: TableCallsMuteResponseDto })
  unmute(
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
    @Session() session: UserSession,
  ) {
    return this.service.unmuteTable(businessId, tableId, session.user.id);
  }
}
