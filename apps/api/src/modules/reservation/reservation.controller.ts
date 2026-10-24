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
  UseInterceptors,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { ReservationService } from './reservation.service';
import {
  CancelReservationDto,
  CreateReservationDto,
  RejectReservationDto,
  ListReservationsQueryDto,
  SeatReservationDto,
  UpdateReservationDto,
} from './dto';
import {
  BusinessRoles,
  RequireBusinessFeature,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
// From their files: specs that load this module stub 'src/lib/common'.
import { CurrentBusinessUser } from 'src/lib/common/decorators/business-user.decorator';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import {
  presentReservationContact,
  presentReservationsContact,
  seesFullGuestContact,
} from 'src/lib/tables/reservation-contact';

/**
 * Guest contact (CX13): every reservation in a response passes
 * `presentReservationContact`, so STAFF and ACCOUNTANT see the guest's
 * phone as its last four digits (`customerPhoneMasked`) and no email;
 * MANAGER+ keep the full contact (the customer-list rule, D8).
 *
 * Reads are not `@HttpCacheTTL`-cached: every mutation is followed by a
 * refetch that must see it (BE-46, TBL-FR-28).
 */
@Controller('business/:businessId/reservations')
@UsePipes(new ValidationPipe({ transform: true }))
@RequireBusinessFeature('reservations')
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class ReservationController {
  constructor(private reservationService: ReservationService) {}

  @Post()
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async create(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Body() dto: CreateReservationDto,
    @Session() session: UserSession,
  ) {
    const reservation = await this.reservationService.create(
      businessId,
      dto,
      session.user.id,
    );

    return {
      message: 'Reservation created successfully',
      reservation: presentReservationContact(reservation, bu?.role),
    };
  }

  /**
   * Filtered, sorted and paged on the server (BE-TBL-02): `total` counts every
   * match, so the client pages without filtering one page itself.
   */
  @Get()
  async findAll(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Query() query: ListReservationsQueryDto,
  ) {
    const pagination = clampPagination(query.limit, query.offset);
    const result = await this.reservationService.findAll(businessId, {
      date: query.date,
      startDate: query.startDate,
      endDate: query.endDate,
      fromTime: query.fromTime,
      status: query.status,
      tableId: query.tableId,
      source: query.source,
      sort: query.sort,
      limit: pagination.limit,
      offset: pagination.offset,
    });

    return {
      reservations: presentReservationsContact(result.reservations, bu?.role),
      total: result.total,
      limit: result.limit,
      offset: result.offset,
    };
  }

  @Get('stats')
  async getStats(@Param('businessId') businessId: string) {
    const stats = await this.reservationService.getStats(businessId);
    return { stats };
  }

  @Get(':id')
  async findById(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
  ) {
    const reservation = await this.reservationService.findById(businessId, id);
    return { reservation: presentReservationContact(reservation, bu?.role) };
  }

  /**
   * Edit and/or move the status. A `status` outside `RESERVATION_TRANSITIONS`
   * is 400 `RESERVATION_INVALID_TRANSITION`; a concurrent change is 409
   * `RESERVATION_STATUS_CONFLICT`.
   */
  @Patch(':id')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async update(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
    @Body() dto: UpdateReservationDto,
    @Session() session: UserSession,
  ) {
    // STAFF never see the full number, so an edit form can't send it back:
    // an empty phone/email from them keeps what is stored instead of
    // wiping it. A new number still replaces it.
    if (!seesFullGuestContact(bu?.role)) {
      if (dto.customerPhone === '' || dto.customerPhone === null)
        delete dto.customerPhone;
      if (dto.customerEmail === '' || dto.customerEmail === null)
        delete dto.customerEmail;
    }
    const reservation = await this.reservationService.update(
      businessId,
      id,
      dto,
      session.user.id,
      session.user.name || null,
    );

    return {
      message: 'Reservation updated successfully',
      reservation: presentReservationContact(reservation, bu?.role),
    };
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async confirm(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    const reservation = await this.reservationService.confirm(
      businessId,
      id,
      session.user.id,
    );

    return {
      message: 'Reservation confirmed successfully',
      reservation: presentReservationContact(reservation, bu?.role),
    };
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async cancel(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
    @Body() body: CancelReservationDto,
    @Session() session: UserSession,
  ) {
    const reservation = await this.reservationService.cancel(
      businessId,
      id,
      session.user.id,
      body?.reason,
    );

    return {
      message: 'Reservation cancelled successfully',
      reservation: presentReservationContact(reservation, bu?.role),
    };
  }

  /**
   * Turn down a booking request (CX11). With `spam: true` (online requests
   * only, else 400 `RESERVATION_NOT_ONLINE`; MANAGER+, else 403
   * `RESERVATION_SPAM_REQUIRES_MANAGER`) the guest hears nothing and their
   * phone and device are blocked here for 30 days.
   */
  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async reject(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() body: RejectReservationDto,
    @Session() session: UserSession,
    @Req() req: { businessUser?: { role?: string } },
  ) {
    const reservation = await this.reservationService.reject(
      businessId,
      id,
      session.user.id,
      {
        reason: body?.reason,
        spam: body?.spam === true,
        role: req.businessUser?.role ?? null,
      },
    );
    const bu = { role: req.businessUser?.role ?? null };

    return {
      message: body?.spam
        ? 'Booking request rejected as spam'
        : 'Booking request rejected',
      reservation: presentReservationContact(reservation, bu?.role),
    };
  }

  /**
   * Seat the party; with a table, the table becomes `occupied` with a session
   * linked to the booking (no order yet). 409 `TABLE_NOT_AVAILABLE` when the
   * table can't take them.
   */
  @Post(':id/seat')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async seat(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
    @Body() body: SeatReservationDto,
    @Session() session: UserSession,
  ) {
    const reservation = await this.reservationService.seat(
      businessId,
      id,
      session.user.id,
      body?.tableId,
      session.user.name || null,
    );

    return {
      message: 'Reservation seated successfully',
      reservation: presentReservationContact(reservation, bu?.role),
    };
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async complete(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    const reservation = await this.reservationService.complete(
      businessId,
      id,
      session.user.id,
    );

    return {
      message: 'Reservation completed successfully',
      reservation: presentReservationContact(reservation, bu?.role),
    };
  }

  @Post(':id/no-show')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async noShow(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    const reservation = await this.reservationService.markNoShow(
      businessId,
      id,
      session.user.id,
    );

    return {
      message: 'Reservation marked as no-show',
      reservation: presentReservationContact(reservation, bu?.role),
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async delete(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    await this.reservationService.delete(businessId, id, session.user.id);

    return {
      message: 'Reservation deleted successfully',
    };
  }
}
