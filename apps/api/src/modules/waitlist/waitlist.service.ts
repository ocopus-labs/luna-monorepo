import * as crypto from 'crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import {
  ACTIVE_WAITLIST_STATUSES,
  SEATABLE_TABLE_STATUSES,
  TABLE_STATUSES,
  canMoveWaitlistEntry,
  type WaitlistStatus,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { emitTableUpdated } from 'src/lib/events';
import { startTableSession } from 'src/lib/tables';
import { WaitlistGateway } from './waitlist.gateway';
import { AddToWaitlistDto } from './dto';

/** 400 `WAITLIST_INVALID_TRANSITION`. */
function invalidWaitlistTransition(from: string, to: string) {
  return new BadRequestException({
    code: 'WAITLIST_INVALID_TRANSITION',
    message: `A ${from} waitlist entry can't be marked ${to}`,
    details: { from, to },
  });
}

/** 409 `WAITLIST_STATUS_CONFLICT`: another device acted first. */
function waitlistRaced() {
  return new ConflictException({
    code: 'WAITLIST_STATUS_CONFLICT',
    message: 'This guest was just updated on another device. Refresh.',
  });
}

export interface SeatWaitlistOptions {
  /** Seat at this table (needs `tables`); it becomes `occupied`, no order yet. */
  tableId?: string;
  staffId?: string | null;
  staffName?: string | null;
}

@Injectable()
export class WaitlistService {
  private readonly logger = new Logger(WaitlistService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly waitlistGateway: WaitlistGateway,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async addToWaitlist(businessId: string, dto: AddToWaitlistDto) {
    const nextPosition = await this.getNextPosition(businessId);
    const trackingToken = crypto.randomBytes(16).toString('hex');
    const estimatedWaitMinutes = await this.estimateWaitTime(
      businessId,
      dto.partySize,
    );

    const entry = await this.prisma.waitlistEntry.create({
      data: {
        restaurantId: businessId,
        customerName: dto.customerName,
        customerPhone: dto.customerPhone,
        partySize: dto.partySize,
        notes: dto.notes,
        position: nextPosition,
        trackingToken,
        estimatedWaitMinutes,
        status: 'waiting',
      },
    });

    this.logger.log(
      `Added waitlist entry ${entry.id} for business ${businessId} at position ${nextPosition}`,
    );

    await this.broadcast(businessId);

    return entry;
  }

  /**
   * Mark the guest notified. No SMS is sent at launch (decision 2026-10-06,
   * SMS deferred; TBL-FR-35): the host tells the guest in person and the
   * public tracker shows the status.
   */
  async notifyCustomer(businessId: string, entryId: string) {
    const updated = await this.move(businessId, entryId, 'notified', {
      notifiedAt: new Date(),
    });
    await this.broadcast(businessId);
    return updated;
  }

  /**
   * Seat the party. With `tableId` (and the `tables` feature on) the entry and
   * the table move in one transaction: the table becomes `occupied` with a
   * session that names the entry and has no order (BE-TBL-06, Q58). The first
   * dine-in order created for that table attaches to the session
   * (`seatOrderAtTable`, BE-POS-02), so Start order doesn't start a second
   * one. Both writes are conditional: a second host gets 409 and nothing
   * changes.
   */
  async seatCustomer(
    businessId: string,
    entryId: string,
    opts: SeatWaitlistOptions = {},
  ) {
    const entry = await this.findEntryOrThrow(businessId, entryId);
    if (!canMoveWaitlistEntry(entry.status, 'seated')) {
      throw invalidWaitlistTransition(entry.status, 'seated');
    }

    if (opts.tableId) {
      const business = await this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { enabledFeatures: true },
      });
      if (!(business?.enabledFeatures ?? []).includes('tables')) {
        throw new BadRequestException(
          'Seating at a table needs the Tables feature. Seat without a table.',
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      const written = await tx.waitlistEntry.updateMany({
        where: {
          id: entryId,
          restaurantId: businessId,
          status: entry.status,
        },
        data: {
          status: 'seated',
          seatedAt: new Date(),
          ...(opts.tableId && { tableId: opts.tableId }),
        },
      });
      if (written.count !== 1) throw waitlistRaced();

      if (opts.tableId) {
        await startTableSession(tx, {
          restaurantId: businessId,
          tableId: opts.tableId,
          allowed: SEATABLE_TABLE_STATUSES.waitlist,
          seed: {
            source: 'waitlist',
            staffId: opts.staffId ?? null,
            staffName: opts.staffName ?? null,
            customerCount: entry.partySize,
            waitlistEntryId: entryId,
          },
        });
      }
    });

    await this.recalculatePositions(businessId);

    this.logger.log(
      `Seated waitlist entry ${entryId} for business ${businessId}${opts.tableId ? ` at table ${opts.tableId}` : ''}`,
    );

    if (opts.tableId) {
      emitTableUpdated(
        this.eventEmitter,
        businessId,
        opts.tableId,
        TABLE_STATUSES.OCCUPIED,
        'session_started',
      );
    }
    await this.broadcast(businessId);

    return this.findEntryOrThrow(businessId, entryId);
  }

  async cancelEntry(businessId: string, entryId: string) {
    const updated = await this.move(businessId, entryId, 'cancelled');
    await this.recalculatePositions(businessId);
    await this.broadcast(businessId);
    return updated;
  }

  async markNoShow(businessId: string, entryId: string) {
    const updated = await this.move(businessId, entryId, 'no_show');
    await this.recalculatePositions(businessId);
    await this.broadcast(businessId);
    return updated;
  }

  async getActiveQueue(businessId: string) {
    return this.prisma.waitlistEntry.findMany({
      where: {
        restaurantId: businessId,
        status: { in: [...ACTIVE_WAITLIST_STATUSES] },
      },
      orderBy: { position: 'asc' },
    });
  }

  async estimateWaitTime(
    businessId: string,
    partySize: number,
  ): Promise<number | null> {
    const recentSeated = await this.prisma.waitlistEntry.findMany({
      where: {
        restaurantId: businessId,
        status: 'seated',
        seatedAt: { not: null },
        partySize: {
          gte: partySize - 2,
          lte: partySize + 2,
        },
      },
      orderBy: { seatedAt: 'desc' },
      take: 20,
      select: {
        joinedAt: true,
        seatedAt: true,
      },
    });

    if (recentSeated.length === 0) {
      return null;
    }

    const totalServiceTimeMs = recentSeated.reduce((sum, entry) => {
      const diff = entry.seatedAt.getTime() - entry.joinedAt.getTime();
      return sum + diff;
    }, 0);

    const avgServiceTimeMinutes =
      totalServiceTimeMs / recentSeated.length / 60000;

    const activeCount = await this.prisma.waitlistEntry.count({
      where: {
        restaurantId: businessId,
        status: { in: [...ACTIVE_WAITLIST_STATUSES] },
      },
    });

    const queuePosition = activeCount + 1;
    const estimated = Math.round(avgServiceTimeMinutes * queuePosition);

    return estimated > 0 ? estimated : null;
  }

  async trackPosition(trackingToken: string) {
    const entry = await this.prisma.waitlistEntry.findUnique({
      where: { trackingToken },
      select: {
        id: true,
        customerName: true,
        partySize: true,
        status: true,
        position: true,
        estimatedWaitMinutes: true,
        notes: true,
        joinedAt: true,
        notifiedAt: true,
        seatedAt: true,
      },
    });

    if (!entry) {
      throw new NotFoundException('Waitlist entry not found');
    }

    return entry;
  }

  /**
   * One status move: validated against `WAITLIST_TRANSITIONS`, written
   * conditionally on the status just read (409 on a race).
   */
  private async move(
    businessId: string,
    entryId: string,
    to: WaitlistStatus,
    extra: Prisma.WaitlistEntryUncheckedUpdateManyInput = {},
  ) {
    const entry = await this.findEntryOrThrow(businessId, entryId);
    if (!canMoveWaitlistEntry(entry.status, to)) {
      throw invalidWaitlistTransition(entry.status, to);
    }

    const written = await this.prisma.waitlistEntry.updateMany({
      where: { id: entryId, restaurantId: businessId, status: entry.status },
      data: { status: to, ...extra },
    });
    if (written.count !== 1) throw waitlistRaced();

    this.logger.log(
      `Waitlist entry ${entryId} ${entry.status} → ${to} (business ${businessId})`,
    );
    return this.findEntryOrThrow(businessId, entryId);
  }

  private async broadcast(businessId: string): Promise<void> {
    const queue = await this.getActiveQueue(businessId);
    this.waitlistGateway.emitQueueUpdate(businessId, queue);
  }

  private async findEntryOrThrow(businessId: string, entryId: string) {
    const entry = await this.prisma.waitlistEntry.findFirst({
      where: {
        id: entryId,
        restaurantId: businessId,
      },
    });

    if (!entry) {
      throw new NotFoundException('Waitlist entry not found');
    }

    return entry;
  }

  private async getNextPosition(businessId: string): Promise<number> {
    const lastEntry = await this.prisma.waitlistEntry.findFirst({
      where: {
        restaurantId: businessId,
        status: { in: [...ACTIVE_WAITLIST_STATUSES] },
      },
      orderBy: { position: 'desc' },
      select: { position: true },
    });

    return (lastEntry?.position ?? 0) + 1;
  }

  private async recalculatePositions(businessId: string): Promise<void> {
    const activeEntries = await this.prisma.waitlistEntry.findMany({
      where: {
        restaurantId: businessId,
        status: { in: [...ACTIVE_WAITLIST_STATUSES] },
      },
      orderBy: { position: 'asc' },
      select: { id: true },
    });

    const updates = activeEntries.map((entry, index) =>
      this.prisma.waitlistEntry.updateMany({
        where: { id: entry.id, restaurantId: businessId },
        data: { position: index + 1 },
      }),
    );

    if (updates.length > 0) {
      await this.prisma.$transaction(updates);
    }
  }
}
