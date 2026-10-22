import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  ACTIVE_RESERVATION_STATUSES,
  HOLDING_RESERVATION_STATUSES,
  USER_ROLES,
  bookingTimeToMinutes,
  getRoleRank,
  SEATABLE_TABLE_STATUSES,
  TABLE_STATUSES,
  canMoveReservation,
  type ReservationStatus,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateReservationDto, UpdateReservationDto } from './dto';
import { AuditLogService, businessToday } from 'src/lib/common';
import {
  emitGuestBooking,
  emitTableUpdated,
  recordBookingOutbox,
  type GuestBookingMoment,
} from 'src/lib/events';
import { recordBookingSpamBlock } from 'src/lib/qr-abuse';
import { publicTimeZone } from 'src/lib/common/utils/public-time-zone.util';
import { wallClockMinutesToUtc } from 'src/lib/common/utils/date.util';
import { startTableSession } from 'src/lib/tables';
import {
  encryptField,
  decryptField,
  isEncryptionEnabled,
  phoneIndexFor,
} from 'src/lib/crypto';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';

const DEFAULT_DURATION = 90; // minutes

/** Timestamp column each target status stamps. */
const STATUS_TIMESTAMP: Partial<Record<ReservationStatus, string>> = {
  confirmed: 'confirmedAt',
  seated: 'seatedAt',
  completed: 'completedAt',
  cancelled: 'cancelledAt',
};

export interface ReservationListParams {
  date?: string;
  startDate?: string;
  endDate?: string;
  /** HH:mm on the first day of the range (BE-DR-13). */
  fromTime?: string;
  status?: string | string[];
  tableId?: string;
  /** CX11: `online` = the online booking queue. */
  source?: string;
  sort?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

/** A status move that is a guest moment on an online booking (CX11). */
const GUEST_MOMENT: Partial<Record<ReservationStatus, GuestBookingMoment>> = {
  confirmed: 'confirmed',
  cancelled: 'cancelled',
};

/** 400 `RESERVATION_INVALID_TRANSITION`. */
export function invalidReservationTransition(
  from: string,
  to: string,
): BadRequestException {
  return new BadRequestException({
    code: 'RESERVATION_INVALID_TRANSITION',
    message: `A ${from} reservation can't be marked ${to}`,
    details: { from, to },
  });
}

/** 409 `RESERVATION_STATUS_CONFLICT`: another device moved it first. */
function reservationRaced(): ConflictException {
  return new ConflictException({
    code: 'RESERVATION_STATUS_CONFLICT',
    message: 'This reservation was just changed on another device. Refresh.',
  });
}

@Injectable()
export class ReservationService {
  private readonly logger = new Logger(ReservationService.name);

  constructor(
    private prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  /** Encrypt a contact PII field for storage (null/empty → null). */
  private encContact(value: string | null | undefined): string | null {
    if (value == null || value === '') return null;
    return isEncryptionEnabled() ? encryptField(value) : value;
  }

  /**
   * Decrypt a reservation's contact PII for API responses. `customerName` is
   * left plaintext (it's shown in conflict messages / used for search, matching
   * the Customer model). Safe on legacy plaintext rows and when disabled.
   */
  private decrypt<T extends Record<string, any> | null>(reservation: T): T {
    if (!reservation) return reservation;
    // The blind index never leaves the service (compliance PR-2), nor do an
    // online booking's tracker token (the guest's credential) and device
    // hash (CX11).
    // The global account id stays too: it would link one guest across
    // businesses; staff see only whether the booking came from an account.
    const {
      phoneIndex: _idx,
      trackingToken: _token,
      deviceHash: _device,
      endCustomerId: _account,
      ...rest
    } = reservation as Record<string, any>;
    return {
      ...(rest as T),
      ...(reservation.customerPhone != null && {
        customerPhone: decryptField(reservation.customerPhone),
      }),
      ...(reservation.customerEmail != null && {
        customerEmail: decryptField(reservation.customerEmail),
      }),
    };
  }

  /**
   * Check if a table has a conflicting reservation at the given date/time.
   * Two reservations conflict if their time windows overlap on the same date.
   */
  private async checkTableConflict(
    restaurantId: string,
    tableId: string,
    reservationDate: string,
    reservationTime: string,
    duration: number | null | undefined,
    excludeReservationId?: string,
  ): Promise<void> {
    const existing = await this.prisma.reservation.findMany({
      where: {
        restaurantId,
        tableId,
        reservationDate,
        status: { in: [...ACTIVE_RESERVATION_STATUSES] },
        ...(excludeReservationId ? { id: { not: excludeReservationId } } : {}),
      },
    });

    if (existing.length === 0) return;

    const newDuration = duration || DEFAULT_DURATION;
    const [newH, newM] = reservationTime.split(':').map(Number);
    const newStart = newH * 60 + newM;
    const newEnd = newStart + newDuration;

    for (const res of existing) {
      const [h, m] = res.reservationTime.split(':').map(Number);
      const existStart = h * 60 + m;
      const existEnd = existStart + (res.duration || DEFAULT_DURATION);

      // Two intervals overlap if one starts before the other ends
      if (newStart < existEnd && existStart < newEnd) {
        throw new ConflictException(
          `Table is already reserved from ${res.reservationTime} to ${this.minutesToTime(existEnd)} by ${res.customerName}`,
        );
      }
    }
  }

  private minutesToTime(minutes: number): string {
    const h = Math.floor(minutes / 60) % 24;
    const m = minutes % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  private async assertTableInBusiness(
    restaurantId: string,
    tableId: string,
  ): Promise<void> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId },
      select: { id: true },
    });
    if (!table) throw new BadRequestException('Table not found');
  }

  async create(
    restaurantId: string,
    dto: CreateReservationDto,
    userId: string,
  ) {
    if (dto.tableId) {
      await this.assertTableInBusiness(restaurantId, dto.tableId);
      await this.checkTableConflict(
        restaurantId,
        dto.tableId,
        dto.reservationDate,
        dto.reservationTime,
        dto.duration,
      );
    }

    const reservation = await this.prisma.reservation.create({
      data: {
        restaurantId,
        tableId: dto.tableId || null,
        customerName: dto.customerName,
        customerPhone: this.encContact(dto.customerPhone),
        // Blind index beside the sealed phone (compliance PR-2).
        phoneIndex: phoneIndexFor(dto.customerPhone),
        customerEmail: this.encContact(dto.customerEmail),
        partySize: dto.partySize,
        reservationDate: dto.reservationDate,
        reservationTime: dto.reservationTime,
        duration: dto.duration || null,
        notes: dto.notes || null,
        specialRequests: dto.specialRequests || null,
        source: 'manual',
        createdBy: userId,
        status: 'pending',
      },
      include: ORDER_TABLE_INCLUDE,
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CREATE',
      'reservation',
      reservation.id,
      // No raw PII in the audit log (resourceId identifies the row).
      { reservationDate: dto.reservationDate },
    );

    // A booking for today holds its table (`reserved`).
    if (dto.tableId) await this.syncTableStatus(dto.tableId, restaurantId);

    this.logger.log(
      `Reservation ${reservation.id} created for ${dto.reservationDate} at restaurant ${restaurantId}`,
    );

    return this.decrypt(reservation);
  }

  async findAll(restaurantId: string, params: ReservationListParams) {
    const where: Prisma.ReservationWhereInput = { restaurantId };

    const firstDay = params.date ?? params.startDate;
    if (params.date) {
      where.reservationDate = params.date;
      if (params.fromTime) where.reservationTime = { gte: params.fromTime };
    } else if (params.startDate || params.endDate) {
      // YYYY-MM-DD and HH:mm sort as strings, so string ranges are exact.
      where.reservationDate = {
        ...(params.startDate && { gte: params.startDate }),
        ...(params.endDate && { lte: params.endDate }),
      };
      if (params.fromTime && firstDay) {
        where.OR = [
          { reservationDate: { gt: firstDay } },
          {
            reservationDate: firstDay,
            reservationTime: { gte: params.fromTime },
          },
        ];
      }
    }

    const statuses =
      params.status === undefined
        ? []
        : Array.isArray(params.status)
          ? params.status
          : params.status.split(',').filter(Boolean);
    if (statuses.length === 1) where.status = statuses[0];
    else if (statuses.length > 1) where.status = { in: statuses };

    if (params.tableId) where.tableId = params.tableId;
    if (params.source) where.source = params.source;

    const direction = params.sort === 'desc' ? 'desc' : 'asc';
    const limit = params.limit || 20;
    const offset = params.offset || 0;

    const [reservations, total] = await Promise.all([
      this.prisma.reservation.findMany({
        where,
        include: ORDER_TABLE_INCLUDE,
        orderBy: [
          { reservationDate: direction },
          { reservationTime: direction },
          { createdAt: direction },
        ],
        take: limit,
        skip: offset,
      }),
      this.prisma.reservation.count({ where }),
    ]);

    return {
      reservations: reservations.map((r) => this.decrypt(r)),
      total,
      limit,
      offset,
    };
  }

  async findById(restaurantId: string, id: string) {
    const reservation = await this.prisma.reservation.findFirst({
      where: { id, restaurantId },
      include: ORDER_TABLE_INCLUDE,
    });

    if (!reservation) {
      throw new NotFoundException(`Reservation with ID ${id} not found`);
    }

    return this.decrypt(reservation);
  }

  /**
   * Edit fields and/or move the status. A status change goes through the
   * same action as its dedicated route (confirm, seat, complete, cancel,
   * no-show), so `RESERVATION_TRANSITIONS` and the table side effects apply
   * whichever route the client used (BE-TBL-01).
   */
  async update(
    restaurantId: string,
    id: string,
    dto: UpdateReservationDto,
    userId: string,
    userName?: string | null,
  ) {
    const existing = await this.findById(restaurantId, id);

    const targetStatus =
      dto.status && dto.status !== existing.status ? dto.status : null;
    // Refuse an illegal move before writing anything.
    if (targetStatus && !canMoveReservation(existing.status, targetStatus)) {
      throw invalidReservationTransition(existing.status, targetStatus);
    }

    if (dto.tableId)
      await this.assertTableInBusiness(restaurantId, dto.tableId);

    const updateData: Prisma.ReservationUncheckedUpdateManyInput = {};
    // A seat move takes its table in the seat transaction, not here.
    if (dto.tableId !== undefined && targetStatus !== 'seated') {
      updateData.tableId = dto.tableId || null;
    }
    if (dto.customerName) updateData.customerName = dto.customerName;
    if (dto.customerPhone !== undefined) {
      updateData.phoneIndex = phoneIndexFor(dto.customerPhone);
      updateData.customerPhone = this.encContact(dto.customerPhone);
    }
    if (dto.customerEmail !== undefined)
      updateData.customerEmail = this.encContact(dto.customerEmail);
    if (dto.partySize !== undefined) updateData.partySize = dto.partySize;
    if (dto.reservationDate) updateData.reservationDate = dto.reservationDate;
    if (dto.reservationTime) updateData.reservationTime = dto.reservationTime;
    // CX11: an online booking's instant follows a moved date or time (its
    // tracker, cancel cut-off and `.ics` read it).
    if (
      (existing as { startsAt?: Date | null }).startsAt &&
      (dto.reservationDate || dto.reservationTime)
    ) {
      const business = await this.prisma.restaurant.findUnique({
        where: { id: restaurantId },
        select: { timezone: true },
      });
      updateData.startsAt = wallClockMinutesToUtc(
        dto.reservationDate || existing.reservationDate,
        bookingTimeToMinutes(dto.reservationTime || existing.reservationTime),
        publicTimeZone(business?.timezone),
      );
    }
    if (dto.duration !== undefined) updateData.duration = dto.duration || null;
    if (dto.notes !== undefined) updateData.notes = dto.notes || null;
    if (dto.specialRequests !== undefined)
      updateData.specialRequests = dto.specialRequests || null;

    const editsFields = Object.keys(updateData).length > 0;
    if (editsFields) {
      // Check table conflict if table, date, or time is changing
      const effectiveTableId =
        updateData.tableId !== undefined
          ? (updateData.tableId as string | null)
          : existing.tableId;
      if (effectiveTableId) {
        await this.checkTableConflict(
          restaurantId,
          effectiveTableId,
          dto.reservationDate || existing.reservationDate,
          dto.reservationTime || existing.reservationTime,
          dto.duration !== undefined ? dto.duration : existing.duration,
          id,
        );
      }

      const written = await this.prisma.reservation.updateMany({
        where: { id, restaurantId, status: existing.status },
        data: updateData,
      });
      if (written.count !== 1) throw reservationRaced();

      await this.auditLogService.create(
        restaurantId,
        userId,
        'UPDATE',
        'reservation',
        id,
        { updatedFields: Object.keys(updateData) },
      );

      // Date or table moved: both tables' holds may have changed.
      const tables = new Set(
        [existing.tableId, updateData.tableId as string | null].filter(
          (t): t is string => typeof t === 'string' && t.length > 0,
        ),
      );
      for (const tableId of tables) {
        await this.syncTableStatus(tableId, restaurantId);
      }
    }

    if (targetStatus) {
      return this.moveTo(restaurantId, id, targetStatus, userId, {
        tableId: dto.tableId,
        userName,
      });
    }

    return this.findById(restaurantId, id);
  }

  /** Dispatch a status move to its action. */
  private moveTo(
    restaurantId: string,
    id: string,
    to: string,
    userId: string,
    opts: { tableId?: string; userName?: string | null; reason?: string },
  ) {
    switch (to) {
      case 'confirmed':
        return this.confirm(restaurantId, id, userId);
      case 'seated':
        return this.seat(restaurantId, id, userId, opts.tableId, opts.userName);
      case 'completed':
        return this.complete(restaurantId, id, userId);
      case 'cancelled':
        return this.cancel(restaurantId, id, userId, opts.reason);
      case 'no_show':
        return this.markNoShow(restaurantId, id, userId);
      default:
        // `pending` is never a target (nothing moves back to it).
        throw invalidReservationTransition('current', to);
    }
  }

  /**
   * One status move: validated against `RESERVATION_TRANSITIONS`, written
   * conditionally on the status just read (409 on a race), then the table's
   * hold is re-evaluated.
   */
  private async transition(
    restaurantId: string,
    id: string,
    to: ReservationStatus,
    userId: string,
    audit: { action: string; details?: Record<string, unknown> },
    extra: Prisma.ReservationUncheckedUpdateManyInput = {},
  ) {
    const reservation = await this.findById(restaurantId, id);
    if (!canMoveReservation(reservation.status, to)) {
      throw invalidReservationTransition(reservation.status, to);
    }

    const stamp = STATUS_TIMESTAMP[to];
    // CX11: an online booking's confirm / cancel is a guest moment, written
    // to the outbox in the same transaction as the move.
    const moment =
      reservation.source === 'online' ? GUEST_MOMENT[to] : undefined;
    await this.prisma.$transaction(async (tx) => {
      const written = await tx.reservation.updateMany({
        where: { id, restaurantId, status: reservation.status },
        data: {
          status: to,
          ...(stamp && { [stamp]: new Date() }),
          ...(to === 'cancelled' && { cancelledBy: 'staff' }),
          ...extra,
        },
      });
      if (written.count !== 1) throw reservationRaced();
      if (moment) await recordBookingOutbox(tx, restaurantId, id, moment);
    });
    if (moment) emitGuestBooking(this.eventEmitter, restaurantId, id, moment);

    if (reservation.tableId) {
      await this.syncTableStatus(reservation.tableId, restaurantId);
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      audit.action,
      'reservation',
      id,
      { from: reservation.status, to, ...audit.details },
    );

    return this.findById(restaurantId, id);
  }

  async confirm(restaurantId: string, id: string, userId: string) {
    return this.transition(restaurantId, id, 'confirmed', userId, {
      action: 'CONFIRM',
    });
  }

  async cancel(
    restaurantId: string,
    id: string,
    userId: string,
    reason?: string,
  ) {
    return this.transition(
      restaurantId,
      id,
      'cancelled',
      userId,
      // Whether a reason was given, never its text (it is sent to the guest).
      { action: 'CANCEL', details: { hasReason: !!reason } },
      { cancellationReason: reason || null },
    );
  }

  /**
   * Turn down a booking request (CX11): `pending` or `confirmed` →
   * `cancelled` by staff, with the reason the guest will read. `spam`
   * (online requests only) stamps `spamAt`, sends the guest nothing and
   * blocks the request's phone and device at this business for 30 days
   * (`qr_blocks`, the same list QR ordering reads), in one transaction.
   */
  async reject(
    restaurantId: string,
    id: string,
    userId: string,
    opts: { reason?: string; spam?: boolean; role?: string | null },
  ) {
    // A spam block stops the guest booking and ordering here for 30 days:
    // MANAGER+, as for rejecting an online order as spam.
    if (
      opts.spam &&
      (!opts.role || getRoleRank(opts.role) < getRoleRank(USER_ROLES.MANAGER))
    ) {
      throw new ForbiddenException({
        code: 'RESERVATION_SPAM_REQUIRES_MANAGER',
        message:
          'Only a manager can reject a booking request as spam. Reject it without spam instead.',
      });
    }
    const reservation = await this.prisma.reservation.findFirst({
      where: { id, restaurantId },
      select: {
        id: true,
        status: true,
        source: true,
        tableId: true,
        customerPhone: true,
        deviceHash: true,
      },
    });
    if (!reservation) {
      throw new NotFoundException(`Reservation with ID ${id} not found`);
    }
    if (opts.spam && reservation.source !== 'online') {
      throw new BadRequestException({
        code: 'RESERVATION_NOT_ONLINE',
        message:
          'Only online booking requests can be rejected as spam. Cancel it instead.',
      });
    }
    if (!canMoveReservation(reservation.status, 'cancelled')) {
      throw invalidReservationTransition(reservation.status, 'cancelled');
    }
    const now = new Date();
    const reason = opts.reason?.trim() || null;
    const notify = reservation.source === 'online' && !opts.spam;
    await this.prisma.$transaction(async (tx) => {
      const written = await tx.reservation.updateMany({
        where: { id, restaurantId, status: reservation.status },
        data: {
          status: 'cancelled',
          cancelledAt: now,
          cancelledBy: 'staff',
          cancellationReason: opts.spam ? null : reason,
          ...(opts.spam && { spamAt: now }),
        },
      });
      if (written.count !== 1) throw reservationRaced();
      if (opts.spam) {
        await recordBookingSpamBlock(tx, {
          restaurantId,
          deviceHash: reservation.deviceHash,
          phone: reservation.customerPhone
            ? decryptField(reservation.customerPhone)
            : null,
          staffId: userId,
          now,
        });
      }
      // The outbox row is written either way (an audit of the moment); the
      // notifier sends nothing for a spam reject.
      if (reservation.source === 'online') {
        await recordBookingOutbox(tx, restaurantId, id, 'cancelled');
      }
    });
    if (notify)
      emitGuestBooking(this.eventEmitter, restaurantId, id, 'cancelled');
    if (reservation.tableId) {
      await this.syncTableStatus(reservation.tableId, restaurantId);
    }
    await this.auditLogService.create(
      restaurantId,
      userId,
      opts.spam ? 'REJECT_SPAM' : 'REJECT',
      'reservation',
      id,
      // Codes only: the reason is the business's text to the guest.
      { from: reservation.status, to: 'cancelled', spam: !!opts.spam },
    );
    return this.findById(restaurantId, id);
  }

  async markNoShow(restaurantId: string, id: string, userId: string) {
    return this.transition(restaurantId, id, 'no_show', userId, {
      action: 'NO_SHOW',
    });
  }

  async complete(restaurantId: string, id: string, userId: string) {
    return this.transition(restaurantId, id, 'completed', userId, {
      action: 'COMPLETE',
    });
  }

  /**
   * Seat the party (BE-TBL-01). With a table (the one given, else the
   * assigned one), the booking and the table move in one transaction: the
   * booking becomes `seated` and the table `occupied` with a session that
   * names the booking (`currentSession.reservationId`) and has no order yet;
   * the first dine-in order for the table attaches to it (BE-TBL-06). Both
   * writes are conditional on the status just read, so a second host gets
   * 409 (`RESERVATION_STATUS_CONFLICT` or `TABLE_NOT_AVAILABLE`) and nothing
   * changes.
   */
  async seat(
    restaurantId: string,
    id: string,
    userId: string,
    tableId?: string,
    userName?: string | null,
  ) {
    const reservation = await this.findById(restaurantId, id);
    if (!canMoveReservation(reservation.status, 'seated')) {
      throw invalidReservationTransition(reservation.status, 'seated');
    }

    const seatTableId = tableId || reservation.tableId;
    if (tableId) await this.assertTableInBusiness(restaurantId, tableId);
    if (seatTableId) {
      await this.checkTableConflict(
        restaurantId,
        seatTableId,
        reservation.reservationDate,
        reservation.reservationTime,
        reservation.duration,
        id,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const written = await tx.reservation.updateMany({
        where: { id, restaurantId, status: reservation.status },
        data: {
          status: 'seated',
          seatedAt: new Date(),
          ...(seatTableId && { tableId: seatTableId }),
        },
      });
      if (written.count !== 1) throw reservationRaced();

      if (seatTableId) {
        await startTableSession(tx, {
          restaurantId,
          tableId: seatTableId,
          allowed: SEATABLE_TABLE_STATUSES.reservation,
          seed: {
            source: 'reservation',
            staffId: userId,
            staffName: userName ?? null,
            customerCount: reservation.partySize,
            reservationId: id,
          },
        });
      }
    });

    // Seated somewhere else: the originally assigned table may be free now.
    if (reservation.tableId && reservation.tableId !== seatTableId) {
      await this.syncTableStatus(reservation.tableId, restaurantId);
    }
    if (seatTableId) {
      emitTableUpdated(
        this.eventEmitter,
        restaurantId,
        seatTableId,
        TABLE_STATUSES.OCCUPIED,
        'session_started',
      );
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'SEAT',
      'reservation',
      id,
      { from: reservation.status, to: 'seated', tableId: seatTableId ?? null },
    );

    return this.findById(restaurantId, id);
  }

  async delete(restaurantId: string, id: string, userId: string) {
    const reservation = await this.findById(restaurantId, id);

    await this.prisma.reservation.delete({
      where: { id, restaurantId },
    });

    if (reservation.tableId) {
      await this.syncTableStatus(reservation.tableId, restaurantId);
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'DELETE',
      'reservation',
      id,
      {},
    );

    this.logger.log(
      `Reservation ${id} deleted from restaurant ${restaurantId}`,
    );
  }

  async getStats(restaurantId: string) {
    const today = await businessToday(this.prisma, restaurantId);

    const [total, todayCount, pending, confirmed, cancelled, upcoming] =
      await Promise.all([
        this.prisma.reservation.count({ where: { restaurantId } }),
        this.prisma.reservation.count({
          where: { restaurantId, reservationDate: today },
        }),
        this.prisma.reservation.count({
          where: { restaurantId, status: 'pending' },
        }),
        this.prisma.reservation.count({
          where: { restaurantId, status: 'confirmed' },
        }),
        this.prisma.reservation.count({
          where: { restaurantId, status: 'cancelled' },
        }),
        this.prisma.reservation.count({
          where: {
            restaurantId,
            reservationDate: { gte: today },
            status: { in: [...HOLDING_RESERVATION_STATUSES] },
          },
        }),
      ]);

    return {
      total,
      today: todayCount,
      upcoming,
      pending,
      confirmed,
      cancelled,
    };
  }

  /**
   * Sync a table's status based on its active reservations.
   * - If there's an active (pending/confirmed) reservation for today, set to 'reserved'
   * - Otherwise, leave it alone (don't override 'occupied' or 'maintenance')
   * - If table was 'reserved' and no more active reservations, set back to 'available'
   *
   * Conditional on the status just read, so it never overwrites a table
   * another device seated in between.
   */
  async syncTableStatus(tableId: string, restaurantId: string): Promise<void> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId },
      select: { id: true, status: true },
    });
    if (!table) return;

    if (
      table.status !== TABLE_STATUSES.AVAILABLE &&
      table.status !== TABLE_STATUSES.RESERVED
    ) {
      return;
    }

    const today = await businessToday(this.prisma, restaurantId);
    const activeReservations = await this.prisma.reservation.count({
      where: {
        restaurantId,
        tableId,
        reservationDate: today,
        status: { in: [...HOLDING_RESERVATION_STATUSES] },
      },
    });

    const next =
      activeReservations > 0
        ? TABLE_STATUSES.RESERVED
        : TABLE_STATUSES.AVAILABLE;
    if (next === table.status) return;

    const written = await this.prisma.table.updateMany({
      where: { id: tableId, restaurantId, status: table.status },
      data: { status: next },
    });
    if (written.count === 1) {
      emitTableUpdated(
        this.eventEmitter,
        restaurantId,
        tableId,
        next,
        'reservation',
      );
    }
  }
}
