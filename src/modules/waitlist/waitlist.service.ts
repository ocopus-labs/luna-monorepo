import * as crypto from 'crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { NotificationService } from 'src/modules/notification';
import { WaitlistGateway } from './waitlist.gateway';
import { AddToWaitlistDto } from './dto';

@Injectable()
export class WaitlistService {
  private readonly logger = new Logger(WaitlistService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationService: NotificationService,
    private readonly waitlistGateway: WaitlistGateway,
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
      `Added ${dto.customerName} to waitlist for business ${businessId} at position ${nextPosition}`,
    );

    const queue = await this.getActiveQueue(businessId);
    this.waitlistGateway.emitQueueUpdate(businessId, queue);

    return entry;
  }

  async notifyCustomer(businessId: string, entryId: string) {
    const entry = await this.findEntryOrThrow(businessId, entryId);

    if (entry.status !== 'waiting') {
      throw new BadRequestException(
        `Cannot notify entry with status "${entry.status}"`,
      );
    }

    const updated = await this.prisma.waitlistEntry.update({
      where: { id: entryId },
      data: {
        status: 'notified',
        notifiedAt: new Date(),
      },
    });

    if (entry.customerPhone) {
      await this.notificationService.sendSms(
        businessId,
        entry.customerPhone,
        `Hi ${entry.customerName}, your table is almost ready! Please head to the host stand.`,
      );
    }

    this.logger.log(
      `Notified waitlist entry ${entryId} for business ${businessId}`,
    );

    const queue = await this.getActiveQueue(businessId);
    this.waitlistGateway.emitQueueUpdate(businessId, queue);

    return updated;
  }

  async seatCustomer(businessId: string, entryId: string) {
    const entry = await this.findEntryOrThrow(businessId, entryId);

    if (entry.status !== 'waiting' && entry.status !== 'notified') {
      throw new BadRequestException(
        `Cannot seat entry with status "${entry.status}"`,
      );
    }

    const updated = await this.prisma.waitlistEntry.update({
      where: { id: entryId },
      data: {
        status: 'seated',
        seatedAt: new Date(),
      },
    });

    await this.recalculatePositions(businessId);

    this.logger.log(
      `Seated waitlist entry ${entryId} for business ${businessId}`,
    );

    const queue = await this.getActiveQueue(businessId);
    this.waitlistGateway.emitQueueUpdate(businessId, queue);

    return updated;
  }

  async cancelEntry(businessId: string, entryId: string) {
    const entry = await this.findEntryOrThrow(businessId, entryId);

    if (entry.status !== 'waiting' && entry.status !== 'notified') {
      throw new BadRequestException(
        `Cannot cancel entry with status "${entry.status}"`,
      );
    }

    const updated = await this.prisma.waitlistEntry.update({
      where: { id: entryId },
      data: {
        status: 'cancelled',
      },
    });

    await this.recalculatePositions(businessId);

    this.logger.log(
      `Cancelled waitlist entry ${entryId} for business ${businessId}`,
    );

    const queue = await this.getActiveQueue(businessId);
    this.waitlistGateway.emitQueueUpdate(businessId, queue);

    return updated;
  }

  async markNoShow(businessId: string, entryId: string) {
    const entry = await this.findEntryOrThrow(businessId, entryId);

    if (entry.status !== 'waiting' && entry.status !== 'notified') {
      throw new BadRequestException(
        `Cannot mark no-show for entry with status "${entry.status}"`,
      );
    }

    const updated = await this.prisma.waitlistEntry.update({
      where: { id: entryId },
      data: {
        status: 'no_show',
      },
    });

    await this.recalculatePositions(businessId);

    this.logger.log(
      `Marked waitlist entry ${entryId} as no-show for business ${businessId}`,
    );

    const queue = await this.getActiveQueue(businessId);
    this.waitlistGateway.emitQueueUpdate(businessId, queue);

    return updated;
  }

  async getActiveQueue(businessId: string) {
    return this.prisma.waitlistEntry.findMany({
      where: {
        restaurantId: businessId,
        status: { in: ['waiting', 'notified'] },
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
      const diff = entry.seatedAt!.getTime() - entry.joinedAt.getTime();
      return sum + diff;
    }, 0);

    const avgServiceTimeMinutes =
      totalServiceTimeMs / recentSeated.length / 60000;

    const activeCount = await this.prisma.waitlistEntry.count({
      where: {
        restaurantId: businessId,
        status: { in: ['waiting', 'notified'] },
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
        status: { in: ['waiting', 'notified'] },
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
        status: { in: ['waiting', 'notified'] },
      },
      orderBy: { position: 'asc' },
      select: { id: true },
    });

    const updates = activeEntries.map((entry, index) =>
      this.prisma.waitlistEntry.update({
        where: { id: entry.id },
        data: { position: index + 1 },
      }),
    );

    if (updates.length > 0) {
      await this.prisma.$transaction(updates);
    }
  }
}
