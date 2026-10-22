import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { maskPhone } from 'src/lib/common/utils/pii-mask';
import { openText, sealText } from 'src/lib/crypto';
import { createHash } from 'crypto';

/** SHA-256 lookup key of a legacy device token (the token is ciphertext). */
export function deviceTokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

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
    /**
     * CX10: `logBody` is what the history row keeps when the text carries a
     * credential (a rider link: only its hash is stored anywhere else);
     * `dltTemplateId` is the DLT-registered template the provider must name
     * (Indian SMS; the flagged guest channels).
     */
    opts: { logBody?: string; dltTemplateId?: string } = {},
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
        body: opts.logBody ?? body,
        status: 'pending',
      },
    });

    await this.smsQueue.add('send-sms', {
      restaurantId,
      recipientId,
      to,
      body,
      notificationLogId: log.id,
      ...(opts.dltTemplateId && { dltTemplateId: opts.dltTemplateId }),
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
      // Sealed at rest (compliance PR-2): opened only for the send job.
      const raw = openText(token.token) ?? '';
      if (!raw) continue;
      const log = await this.prisma.notificationLog.create({
        data: {
          restaurantId,
          recipientId: userId,
          type: 'push',
          channel: 'firebase',
          // Never the token: a short prefix of its hash identifies the device.
          recipient: `device:${(token.tokenHash ?? deviceTokenHash(raw)).slice(0, 12)}`,
          subject: title,
          body,
          status: 'pending',
        },
      });

      await this.pushQueue.add('send-push', {
        restaurantId,
        recipientId: userId,
        token: raw,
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
    // The token is sealed; its SHA-256 is the lookup key (compliance PR-2).
    // A row from before the backfill is matched by its plaintext once.
    const tokenHash = deviceTokenHash(token);
    await this.prisma.deviceToken.updateMany({
      where: { userId, token, tokenHash: null },
      data: { tokenHash, token: sealText(token, { untrusted: true }) ?? token },
    });
    const row = await this.prisma.deviceToken.upsert({
      where: { userId_tokenHash: { userId, tokenHash } },
      create: {
        userId,
        restaurantId,
        token: sealText(token, { untrusted: true }) ?? token,
        tokenHash,
        platform,
      },
      update: { active: true, platform, restaurantId },
      select: {
        id: true,
        platform: true,
        active: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return row;
  }

  async removeDevice(userId: string, token: string) {
    const tokenHash = deviceTokenHash(token);
    return this.prisma.deviceToken.updateMany({
      where: { userId, OR: [{ tokenHash }, { token, tokenHash: null }] },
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
