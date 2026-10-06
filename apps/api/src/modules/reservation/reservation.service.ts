import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateReservationDto, UpdateReservationDto } from './dto';
import { AuditLogService, businessToday } from 'src/lib/common';
import {
  encryptField,
  decryptField,
  isEncryptionEnabled,
} from 'src/lib/crypto';

const DEFAULT_DURATION = 90; // minutes

@Injectable()
export class ReservationService {
  private readonly logger = new Logger(ReservationService.name);

  constructor(
    private prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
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
    return {
      ...reservation,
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
    tableId: string,
    reservationDate: string,
    reservationTime: string,
    duration: number | null | undefined,
    excludeReservationId?: string,
  ): Promise<void> {
    const existing = await this.prisma.reservation.findMany({
      where: {
        tableId,
        reservationDate,
        status: { in: ['pending', 'confirmed', 'seated'] },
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

  async create(
    restaurantId: string,
    dto: CreateReservationDto,
    userId: string,
  ) {
    if (dto.tableId) {
      const table = await this.prisma.table.findFirst({
        where: { id: dto.tableId, restaurantId },
      });
      if (!table) {
        throw new BadRequestException('Table not found');
      }

      await this.checkTableConflict(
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
      include: { table: true },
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

    this.logger.log(
      `Reservation created for ${dto.customerName} on ${dto.reservationDate} at restaurant ${restaurantId}`,
    );

    return this.decrypt(reservation);
  }

  async findAll(
    restaurantId: string,
    params: {
      date?: string;
      startDate?: string;
      endDate?: string;
      status?: string;
      limit?: number;
      offset?: number;
    },
  ) {
    const where: Record<string, unknown> = { restaurantId };

    if (params.date) {
      where.reservationDate = params.date;
    } else if (params.startDate || params.endDate) {
      const dateFilter: Record<string, string> = {};
      if (params.startDate) dateFilter.gte = params.startDate;
      if (params.endDate) dateFilter.lte = params.endDate;
      where.reservationDate = dateFilter;
    }

    if (params.status) {
      where.status = params.status;
    }

    const [reservations, total] = await Promise.all([
      this.prisma.reservation.findMany({
        where,
        include: { table: true },
        orderBy: [{ reservationDate: 'asc' }, { reservationTime: 'asc' }],
        take: params.limit || 50,
        skip: params.offset || 0,
      }),
      this.prisma.reservation.count({ where }),
    ]);

    return { reservations: reservations.map((r) => this.decrypt(r)), total };
  }

  async findById(restaurantId: string, id: string) {
    const reservation = await this.prisma.reservation.findFirst({
      where: { id, restaurantId },
      include: { table: true },
    });

    if (!reservation) {
      throw new NotFoundException(`Reservation with ID ${id} not found`);
    }

    return this.decrypt(reservation);
  }

  async update(
    restaurantId: string,
    id: string,
    dto: UpdateReservationDto,
    userId: string,
  ) {
    const existing = await this.findById(restaurantId, id);

    if (dto.tableId) {
      const table = await this.prisma.table.findFirst({
        where: { id: dto.tableId, restaurantId },
      });
      if (!table) {
        throw new BadRequestException('Table not found');
      }
    }

    // Check table conflict if table, date, or time is changing
    const effectiveTableId =
      dto.tableId !== undefined ? dto.tableId : existing.tableId;
    const effectiveDate = dto.reservationDate || existing.reservationDate;
    const effectiveTime = dto.reservationTime || existing.reservationTime;
    const effectiveDuration =
      dto.duration !== undefined ? dto.duration : existing.duration;

    if (effectiveTableId) {
      await this.checkTableConflict(
        effectiveTableId,
        effectiveDate,
        effectiveTime,
        effectiveDuration,
        id,
      );
    }

    const updateData: Record<string, unknown> = {};

    if (dto.tableId !== undefined) updateData.tableId = dto.tableId || null;
    if (dto.customerName) updateData.customerName = dto.customerName;
    if (dto.customerPhone !== undefined)
      updateData.customerPhone = this.encContact(dto.customerPhone);
    if (dto.customerEmail !== undefined)
      updateData.customerEmail = this.encContact(dto.customerEmail);
    if (dto.partySize !== undefined) updateData.partySize = dto.partySize;
    if (dto.reservationDate) updateData.reservationDate = dto.reservationDate;
    if (dto.reservationTime) updateData.reservationTime = dto.reservationTime;
    if (dto.duration !== undefined) updateData.duration = dto.duration || null;
    if (dto.status) updateData.status = dto.status;
    if (dto.notes !== undefined) updateData.notes = dto.notes || null;
    if (dto.specialRequests !== undefined)
      updateData.specialRequests = dto.specialRequests || null;

    const reservation = await this.prisma.reservation.update({
      where: { id },
      data: updateData,
      include: { table: true },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'UPDATE',
      'reservation',
      id,
      { updatedFields: Object.keys(dto) },
    );

    return this.decrypt(reservation);
  }

  async confirm(restaurantId: string, id: string, userId: string) {
    const reservation = await this.findById(restaurantId, id);

    if (reservation.status !== 'pending') {
      throw new BadRequestException(
        `Cannot confirm reservation with status "${reservation.status}"`,
      );
    }

    const updated = await this.prisma.reservation.update({
      where: { id },
      data: {
        status: 'confirmed',
        confirmedAt: new Date(),
      },
      include: { table: true },
    });

    // Mark table as reserved if it has an assigned table
    if (reservation.tableId) {
      await this.syncTableStatus(reservation.tableId, restaurantId);
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CONFIRM',
      'reservation',
      id,
      {},
    );

    return this.decrypt(updated);
  }

  async cancel(
    restaurantId: string,
    id: string,
    userId: string,
    reason?: string,
  ) {
    const reservation = await this.findById(restaurantId, id);

    if (
      reservation.status === 'completed' ||
      reservation.status === 'cancelled'
    ) {
      throw new BadRequestException(
        `Cannot cancel reservation with status "${reservation.status}"`,
      );
    }

    const updated = await this.prisma.reservation.update({
      where: { id },
      data: {
        status: 'cancelled',
        cancelledAt: new Date(),
        cancellationReason: reason || null,
      },
      include: { table: true },
    });

    // Re-evaluate table status (may revert to available if no other reservations)
    if (reservation.tableId) {
      await this.syncTableStatus(reservation.tableId, restaurantId);
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CANCEL',
      'reservation',
      id,
      { reason },
    );

    return this.decrypt(updated);
  }

  async seat(
    restaurantId: string,
    id: string,
    userId: string,
    tableId?: string,
  ) {
    const reservation = await this.findById(restaurantId, id);

    if (
      reservation.status !== 'pending' &&
      reservation.status !== 'confirmed'
    ) {
      throw new BadRequestException(
        `Cannot seat reservation with status "${reservation.status}"`,
      );
    }

    const updateData: Record<string, unknown> = {
      status: 'seated',
      seatedAt: new Date(),
    };

    const seatTableId = tableId || reservation.tableId;
    if (tableId) {
      const table = await this.prisma.table.findFirst({
        where: { id: tableId, restaurantId },
      });
      if (!table) {
        throw new BadRequestException('Table not found');
      }
      updateData.tableId = tableId;
    }

    if (seatTableId) {
      await this.checkTableConflict(
        seatTableId,
        reservation.reservationDate,
        reservation.reservationTime,
        reservation.duration,
        id,
      );
    }

    const updated = await this.prisma.reservation.update({
      where: { id },
      data: updateData,
      include: { table: true },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'SEAT',
      'reservation',
      id,
      { tableId: tableId || reservation.tableId },
    );

    return this.decrypt(updated);
  }

  async complete(restaurantId: string, id: string, userId: string) {
    const reservation = await this.findById(restaurantId, id);

    if (reservation.status !== 'seated' && reservation.status !== 'confirmed') {
      throw new BadRequestException(
        `Cannot complete reservation with status "${reservation.status}"`,
      );
    }

    const updated = await this.prisma.reservation.update({
      where: { id },
      data: {
        status: 'completed',
        completedAt: new Date(),
      },
      include: { table: true },
    });

    // Re-evaluate table status
    if (reservation.tableId) {
      await this.syncTableStatus(reservation.tableId, restaurantId);
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'COMPLETE',
      'reservation',
      id,
      {},
    );

    return this.decrypt(updated);
  }

  async delete(restaurantId: string, id: string, userId: string) {
    await this.findById(restaurantId, id);

    await this.prisma.reservation.delete({
      where: { id },
    });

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
            status: { in: ['pending', 'confirmed'] },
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
   */
  async syncTableStatus(tableId: string, restaurantId: string): Promise<void> {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId },
    });
    if (!table) return;

    // Don't touch occupied/maintenance/out_of_service tables
    if (
      table.status === 'occupied' ||
      table.status === 'maintenance' ||
      table.status === 'out_of_service'
    ) {
      return;
    }

    const today = await businessToday(this.prisma, restaurantId);
    const activeReservations = await this.prisma.reservation.count({
      where: {
        restaurantId,
        tableId,
        reservationDate: today,
        status: { in: ['pending', 'confirmed'] },
      },
    });

    if (activeReservations > 0 && table.status !== 'reserved') {
      await this.prisma.table.update({
        where: { id: tableId },
        data: { status: 'reserved' },
      });
    } else if (activeReservations === 0 && table.status === 'reserved') {
      await this.prisma.table.update({
        where: { id: tableId },
        data: { status: 'available' },
      });
    }
  }

  /**
   * Called by TableService when starting a session on a reserved table.
   * Finds the active reservation for this table and marks it as seated.
   */
  async seatActiveReservation(
    tableId: string,
    restaurantId: string,
  ): Promise<void> {
    const today = await businessToday(this.prisma, restaurantId);

    const reservation = await this.prisma.reservation.findFirst({
      where: {
        tableId,
        restaurantId,
        reservationDate: today,
        status: { in: ['pending', 'confirmed'] },
      },
      orderBy: { reservationTime: 'asc' },
    });

    if (reservation) {
      await this.prisma.reservation.update({
        where: { id: reservation.id },
        data: {
          status: 'seated',
          seatedAt: new Date(),
        },
      });

      this.logger.log(
        `Auto-seated reservation ${reservation.id} for ${reservation.customerName}`,
      );
    }
  }
}
