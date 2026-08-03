import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Session,
  UserSession,
} from 'src/lib/common';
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
}
