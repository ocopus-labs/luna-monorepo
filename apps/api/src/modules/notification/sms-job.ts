import { Injectable } from '@nestjs/common';

/**
 * The SMS queue's job data (CX follow-up to CX10/CX11): ids and a template
 * key, never the number, the words or a link. A tracker, booking or rider
 * link is a bearer credential, and Redis keeps BullMQ jobs (completed and
 * failed ones too) in plaintext, so the worker rebuilds the recipient and
 * the body at send time from the tenant-scoped rows, the way the guest push
 * job rebuilds its link (`guest-notify-queue.ts`).
 */
export type SmsTemplateKey =
  | 'order_status'
  | 'rider_link'
  | 'booking_requested'
  | 'booking_confirmed'
  | 'booking_cancelled'
  | 'alteration_ready'
  | 'dues_reminder';

export interface SmsJobRefs {
  /** `order_status`: the order and the status the text is about. */
  readonly orderId?: string;
  readonly status?: string;
  /** `booking_*`: the online booking. */
  readonly reservationId?: string;
  /** `rider_link`: the delivery. */
  readonly deliveryId?: string;
  /** `alteration_ready` (RX-49): the alteration ticket. */
  readonly ticketId?: string;
  /** `dues_reminder` (RX-69): the reminder (its link is re-checked at send time). */
  readonly reminderId?: string;
}

export interface SmsJobData {
  businessId: string;
  /** @deprecated Same value as `businessId`; read `businessId`. TODO(FND-3): remove. */
  restaurantId?: string;
  /** The `notification_logs` row this send updates. */
  notificationLogId: string;
  template: SmsTemplateKey;
  refs: SmsJobRefs;
  /**
   * `rider_link` and `dues_reminder` (RX-69): the link's token sealed with the field key
   * (`sealText`). Only its SHA-256 is stored on the delivery, so it can't be
   * re-read at send time; the worker opens it, checks it still matches the
   * delivery's current link (a rotated link is not sent) and builds the URL.
   */
  sealedSecret?: string;
  /** The DLT template id a flagged guest text names (Indian SMS). */
  dltTemplateId?: string;
}

/**
 * A job queued before this change (`to` + `body`): still sent, so a deploy
 * doesn't drop texts already in the queue. Nothing queues this shape now.
 */
export interface LegacySmsJobData {
  /** Jobs this old were written with `restaurantId` only. */
  businessId?: string;
  restaurantId?: string;
  recipientId?: string;
  to: string;
  body: string;
  notificationLogId?: string;
  dltTemplateId?: string;
}

/** What a composer hands the worker: send this, or don't (and why; never PII). */
export type SmsComposeResult =
  { readonly to: string; readonly body: string } | { readonly skip: string };

export type SmsComposer = (job: SmsJobData) => Promise<SmsComposeResult>;

/**
 * Who rebuilds which template at send time. The order listener registers
 * `order_status`; the guest channels (another module, which imports this
 * one) register `rider_link` and the booking keys, from their constructors,
 * so every composer is in place before a worker takes a job.
 */
@Injectable()
export class SmsComposerRegistry {
  private readonly composers = new Map<SmsTemplateKey, SmsComposer>();

  register(keys: readonly SmsTemplateKey[], composer: SmsComposer): void {
    for (const key of keys) this.composers.set(key, composer);
  }

  /**
   * Rebuild a job's text. A template nobody registered throws, so BullMQ
   * retries it rather than marking a real text as skipped.
   */
  async compose(job: SmsJobData): Promise<SmsComposeResult> {
    const composer = this.composers.get(job.template);
    if (!composer) {
      throw new Error(`No SMS composer for template ${job.template}`);
    }
    return composer(job);
  }
}

export function isLegacySmsJob(
  data: SmsJobData | LegacySmsJobData,
): data is LegacySmsJobData {
  return (
    !('template' in data) &&
    typeof data.to === 'string' &&
    typeof data.body === 'string'
  );
}
