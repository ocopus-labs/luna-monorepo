import { Injectable, Logger } from '@nestjs/common';
import { isWhatsappStopKeyword } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  WhatsappProvider,
  normalizeWhatsappNumber,
  notificationAddressHash,
  type MetaWebhookEvent,
} from 'src/lib/whatsapp';

export const WHATSAPP_WEBHOOK_PROVIDER = 'whatsapp';

/** Statuses a delivery may move to from each status (never backwards). */
const NEXT: Record<'sent' | 'delivered' | 'read' | 'failed', string[]> = {
  sent: ['queued'],
  delivered: ['queued', 'sent'],
  read: ['queued', 'sent', 'delivered'],
  failed: ['queued', 'sent', 'delivered'],
};

export const STOP_REPLY =
  "You won't get daily summaries on WhatsApp any more. To turn them back on, ask the owner to add your number again.";

/**
 * `webhook/whatsapp` processing (WA-04). Each event is stored once in
 * `webhook_events` (provider `whatsapp`, key per message and status), so
 * Meta's retries never apply twice. What we store carries no phone number
 * and no message text: a status keeps its message id and code, an inbound
 * message only the keyed hash of its sender and whether it said STOP.
 *
 * - **Status** updates move `daily_summary_deliveries` forward only
 *   (sent → delivered → read; failed records the code).
 * - **STOP / UNSUBSCRIBE** stops every recipient with that number, in every
 *   business, and skips anything still queued for them; one reply confirms
 *   it (free: STOP opened the 24 h window).
 * - **Template** review, category and quality changes are logged for ops
 *   (R2: a re-categorised template costs 7.5x).
 */
@Injectable()
export class WhatsappWebhookService {
  private readonly logger = new Logger(WhatsappWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsappProvider,
  ) {}

  async handle(
    events: MetaWebhookEvent[],
  ): Promise<{ processed: number; duplicates: number }> {
    let processed = 0;
    let duplicates = 0;
    for (const e of events) {
      const { key, type, stored } = this.storable(e);
      const first = await this.store(key, type, stored);
      if (!first) {
        duplicates += 1;
        continue;
      }
      try {
        await this.process(e);
        await this.finish(first, 'processed');
        processed += 1;
      } catch (err) {
        this.logger.warn(
          `whatsapp webhook ${type} not processed: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'unknown'}`,
        );
        await this.finish(first, 'failed', 'processing error');
      }
    }
    return { processed, duplicates };
  }

  private storable(e: MetaWebhookEvent): {
    key: string;
    type: string;
    stored: Record<string, unknown>;
  } {
    if (e.kind === 'status') {
      return {
        key: `status:${e.messageId}:${e.status}`,
        type: `message.${e.status}`,
        stored: {
          messageId: e.messageId,
          status: e.status,
          errorCode: e.errorCode ?? null,
        },
      };
    }
    if (e.kind === 'inbound') {
      return {
        key: `inbound:${e.messageId}`,
        type: 'message.inbound',
        stored: {
          messageId: e.messageId,
          senderHash: notificationAddressHash(
            'whatsapp',
            normalizeWhatsappNumber(e.from) ?? e.from,
          ),
          stop: isWhatsappStopKeyword(e.text),
        },
      };
    }
    return {
      key: `template:${e.template}:${e.field}:${e.event}:${new Date().toISOString().slice(0, 13)}`,
      type: e.field,
      stored: { template: e.template, event: e.event },
    };
  }

  /** Insert once per (provider, key); null when it was already processed. */
  private async store(
    key: string,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO "webhook_events"
        ("id", "provider", "event_type", "event_id", "payload", "status",
         "attempts", "created_at", "updated_at")
      VALUES
        (gen_random_uuid()::text, ${WHATSAPP_WEBHOOK_PROVIDER}, ${type}, ${key.slice(0, 255)},
         ${JSON.stringify(payload)}::jsonb, 'processing', 1, now(), now())
      ON CONFLICT ("provider", "event_id") DO NOTHING
      RETURNING "id"`;
    if (rows.length > 0) return rows[0].id;
    // Seen before: re-run only one that failed last time.
    const retry = await this.prisma.webhookEvent.updateMany({
      where: {
        provider: WHATSAPP_WEBHOOK_PROVIDER,
        eventId: key.slice(0, 255),
        status: 'failed',
      },
      data: { status: 'processing', attempts: { increment: 1 } },
    });
    if (retry.count === 0) return null;
    const row = await this.prisma.webhookEvent.findUnique({
      where: {
        provider_eventId: {
          provider: WHATSAPP_WEBHOOK_PROVIDER,
          eventId: key.slice(0, 255),
        },
      },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  private async finish(
    id: string,
    status: 'processed' | 'failed',
    error?: string,
  ) {
    await this.prisma.webhookEvent.update({
      where: { id },
      data: {
        status,
        ...(status === 'processed'
          ? { processedAt: new Date() }
          : { errorMessage: error }),
      },
    });
  }

  private async process(e: MetaWebhookEvent): Promise<void> {
    if (e.kind === 'status') {
      await this.prisma.dailySummaryDelivery.updateMany({
        where: {
          providerMessageId: e.messageId,
          status: { in: NEXT[e.status] },
        },
        data: {
          status: e.status,
          ...(e.status === 'failed' && {
            error: `whatsapp:${e.errorCode ?? 'failed'}`,
          }),
        },
      });
      return;
    }
    if (e.kind === 'inbound') {
      if (!isWhatsappStopKeyword(e.text)) return;
      await this.stopNumber(e.from);
      return;
    }
    this.logger.warn(
      `WhatsApp template ${e.template}: ${e.field} → ${e.event}. Check it is still approved as utility.`,
    );
  }

  /** STOP: every recipient with this number, in every business. */
  private async stopNumber(e164: string): Promise<void> {
    // Hash what the recipient row was hashed from (E.164 via libphonenumber):
    // a wa_id isn't always the E.164 form (Mexico, some Brazil numbers).
    const hash = notificationAddressHash(
      'whatsapp',
      normalizeWhatsappNumber(e164) ?? e164,
    );
    const recipients = await this.prisma.notificationRecipient.findMany({
      where: {
        addressHash: hash,
        channel: 'whatsapp',
        status: { in: ['active', 'pending'] },
      },
      select: { id: true, restaurantId: true, userId: true },
    });
    if (recipients.length === 0) return;
    const ids = recipients.map((r) => r.id);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.notificationRecipient.updateMany({
        where: { id: { in: ids }, addressHash: hash },
        data: {
          status: 'stopped',
          stoppedAt: now,
          stoppedVia: 'stop_keyword',
          codeHash: null,
        },
      }),
      this.prisma.dailySummaryDelivery.updateMany({
        where: { recipientId: { in: ids }, status: 'queued' },
        data: { status: 'skipped', error: 'stopped' },
      }),
      ...recipients.map((r) =>
        this.prisma.auditLog.create({
          data: {
            restaurantId: r.restaurantId,
            userId: r.userId,
            action: 'notifications.recipient_stopped',
            resource: 'notification_recipient',
            resourceId: r.id,
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
            details: { channel: 'whatsapp', via: 'stop_keyword' } as object,
          },
        }),
      ),
    ]);
    const reply = await this.whatsapp.sendText(e164, STOP_REPLY);
    if (!reply.ok) this.logger.warn(`STOP reply not sent: ${reply.reason}`);
  }
}
