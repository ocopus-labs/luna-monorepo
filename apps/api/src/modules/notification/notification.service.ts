import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { maskPhone } from 'src/lib/common/utils/pii-mask';
import { openText, sealText } from 'src/lib/crypto';
import { createHash } from 'crypto';
import type { SmsJobData, SmsJobRefs, SmsTemplateKey } from './sms-job';
import type { PushJobData } from 'src/lib/queues';
import { tenantJobKeys } from 'src/lib/queues/job-business-id';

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

  /**
   * Queue a text. The job carries ids and a template key only
   * ({@link SmsJobData}): the worker rebuilds the number and the words at
   * send time, so no phone, body or link (a bearer credential) sits in
   * Redis. `recipient` is only masked into the history row; `logBody` is
   * what the row keeps, with any link replaced by a placeholder.
   */
  async queueSms(
    businessId: string,
    p: {
      recipient: string;
      logBody: string;
      template: SmsTemplateKey;
      refs: SmsJobRefs;
      sealedSecret?: string;
      dltTemplateId?: string;
      recipientId?: string;
    },
  ) {
    const log = await this.prisma.notificationLog.create({
      data: {
        businessId,
        recipientId: p.recipientId,
        type: 'sms',
        channel: 'twilio',
        // Masked: the worker re-reads the number from the order, booking or
        // delivery, never from this row, and notifications/history only
        // needs a recognisable suffix (BE-CUS-29).
        recipient: maskPhone(p.recipient),
        body: p.logBody,
        status: 'pending',
      },
    });

    const job: SmsJobData = {
      // both tenant keys for one release (FND-2)
      ...tenantJobKeys(businessId),
      notificationLogId: log.id,
      template: p.template,
      refs: p.refs,
      ...(p.sealedSecret && { sealedSecret: p.sealedSecret }),
      ...(p.dltTemplateId && { dltTemplateId: p.dltTemplateId }),
    };
    await this.smsQueue.add('send-sms', job);

    this.logger.log(`SMS queued: ${log.id} (${p.template})`);
    return log;
  }

  async sendPush(
    businessId: string,
    userId: string,
    title: string,
    body: string,
    data?: Record<string, string>,
  ) {
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId, businessId, active: true },
    });

    const logs = [];
    for (const token of tokens) {
      // Sealed at rest (compliance PR-2): opened only for the send job.
      const raw = openText(token.token) ?? '';
      if (!raw) continue;
      const log = await this.prisma.notificationLog.create({
        data: {
          businessId,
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

      const job: PushJobData = {
        // both tenant keys for one release (FND-2)
        ...tenantJobKeys(businessId),
        recipientId: userId,
        token: raw,
        title,
        body,
        data,
        notificationLogId: log.id,
      };
      await this.pushQueue.add('send-push', job);

      logs.push(log);
    }

    this.logger.log(`Push queued: ${logs.length} devices for user ${userId}`);
    return logs;
  }

  async registerDevice(
    userId: string,
    businessId: string,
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
        businessId,
        token: sealText(token, { untrusted: true }) ?? token,
        tokenHash,
        platform,
      },
      update: { active: true, platform, businessId },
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
    businessId: string,
    options?: {
      type?: string;
      status?: string;
      limit?: number;
      offset?: number;
    },
  ) {
    const where: any = { businessId };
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
