import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Session,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { AppointmentService } from './appointment.service';
import {
  AvailabilityQueryDto,
  CreateAppointmentDto,
  ListAppointmentsQueryDto,
  RescheduleAppointmentDto,
  UpdateAppointmentStatusDto,
} from './dto';

/**
 * Booking is front-desk work, so STAFF can do all of it. The guard stack is
 * global (`app.module.ts`): AuthGuard -> RolesGuard -> BusinessAccessGuard ->
 * FeatureAccessGuard, and `businessId` is safe to take from the path because
 * BusinessAccessGuard has already proven membership against that exact param.
 */
/**
 * Just the two fields the audit trail wants off the request. Narrower than
 * `Request` so nothing else on it can quietly become an input.
 */
interface RequestContext {
  ip?: string;
  headers: Record<string, string | undefined>;
}

const BOOKING_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;

@Controller('business/:businessId/appointments')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@RequireBusinessFeature('appointments')
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class AppointmentController {
  constructor(private readonly service: AppointmentService) {}

  @Get()
  @BusinessRoles(...BOOKING_ROLES)
  list(
    @Param('businessId') businessId: string,
    @Query() query: ListAppointmentsQueryDto,
  ) {
    return this.service.list(businessId, query);
  }

  /**
   * Declared before `:id` so the literal segment is not swallowed by the
   * parameterised route.
   */
  @Get('availability')
  @BusinessRoles(...BOOKING_ROLES)
  availability(
    @Param('businessId') businessId: string,
    @Query() query: AvailabilityQueryDto,
  ) {
    return this.service.availability(businessId, query);
  }

  @Get(':id')
  @BusinessRoles(...BOOKING_ROLES)
  get(@Param('businessId') businessId: string, @Param('id') id: string) {
    return this.service.get(businessId, id);
  }

  @Post()
  @BusinessRoles(...BOOKING_ROLES)
  create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateAppointmentDto,
    @Session() session: UserSession,
  ) {
    return this.service.create(businessId, session.user.id, dto);
  }

  @Patch(':id/reschedule')
  @BusinessRoles(...BOOKING_ROLES)
  reschedule(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: RescheduleAppointmentDto,
    @Session() session: UserSession,
  ) {
    return this.service.reschedule(businessId, session.user.id, id, dto);
  }

  @Patch(':id/status')
  @BusinessRoles(...BOOKING_ROLES)
  updateStatus(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateAppointmentStatusDto,
    @Session() session: UserSession,
  ) {
    return this.service.updateStatus(
      businessId,
      session.user.id,
      id,
      dto.status,
      dto.reason,
    );
  }

  /**
   * Money path. Takes no body on purpose — every input is either the
   * appointment or the catalog, both read server-side. There is nothing a
   * client could send here that would not be a price it had chosen for itself.
   */
  @Post(':id/checkout')
  @BusinessRoles(...BOOKING_ROLES)
  checkout(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: RequestContext,
  ) {
    return this.service.checkout(
      businessId,
      session.user.id,
      session.user.name || 'Staff',
      id,
      { ipAddress: req.ip, userAgent: req.headers['user-agent'] },
    );
  }
}
