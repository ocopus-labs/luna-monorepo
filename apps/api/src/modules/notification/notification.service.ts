import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { maskPhone } from 'src/lib/common/utils/pii-mask';

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('sms') private readonly smsQueue: Queue,
    @InjectQueue('push') private readonly pushQueue: Queue,
    @InjectQueue('email') private readonly emailQueue: Queue,
  ) {}

  async sendSms(
    restaurantId: string,
    to: string,
    body: string,
    recipientId?: string,
  ) {
    const log = await this.prisma.notificationLog.create({
      data: {
        restaurantId,
        recipientId,
        type: 'sms',
        channel: 'twilio',
        // Masked: the SMS job sends to `to` from its payload, never from this
        // row, and notifications/history only needs a recognisable suffix
        // (BE-CUS-29).
        recipient: maskPhone(to),
        body,
        status: 'pending',
      },
    });

    await this.smsQueue.add('send-sms', {
      restaurantId,
      recipientId,
      to,
      body,
      notificationLogId: log.id,
    });

    this.logger.log(`SMS queued: ${log.id} → ${maskPhone(to)}`);
    return log;
  }

  async sendPush(
    restaurantId: string,
    userId: string,
    title: string,
    body: string,
    data?: Record<string, string>,
  ) {
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId, restaurantId, active: true },
    });

    const logs = [];
    for (const token of tokens) {
      const log = await this.prisma.notificationLog.create({
        data: {
          restaurantId,
          recipientId: userId,
          type: 'push',
          channel: 'firebase',
          recipient: token.token,
          subject: title,
          body,
          status: 'pending',
        },
      });

      await this.pushQueue.add('send-push', {
        restaurantId,
        recipientId: userId,
        token: token.token,
        title,
        body,
        data,
        notificationLogId: log.id,
      });

      logs.push(log);
    }

    this.logger.log(`Push queued: ${logs.length} devices for user ${userId}`);
    return logs;
  }

  async registerDevice(
    userId: string,
    restaurantId: string,
    token: string,
    platform: string,
  ) {
    return this.prisma.deviceToken.upsert({
      where: { userId_token: { userId, token } },
      create: { userId, restaurantId, token, platform },
      update: { active: true, platform, restaurantId },
    });
  }

  async removeDevice(userId: string, token: string) {
    return this.prisma.deviceToken.updateMany({
      where: { userId, token },
      data: { active: false },
    });
  }

  async getHistory(
    restaurantId: string,
    options?: {
      type?: string;
      status?: string;
      limit?: number;
      offset?: number;
    },
  ) {
    const where: any = { restaurantId };
    if (options?.type) where.type = options.type;
    if (options?.status) where.status = options.status;

    const [logs, total] = await this.prisma.$transaction([
      this.prisma.notificationLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: options?.limit || 25,
        skip: options?.offset || 0,
      }),
      this.prisma.notificationLog.count({ where }),
    ]);

    return { logs, total };
  }
}
