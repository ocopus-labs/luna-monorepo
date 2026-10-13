import type { PushChannel } from '@ocopus/domain';
import type { PushContent } from '../push-payload';

/**
 * One sender per channel behind one interface (native-apps-brief §6.2
 * PUSH-04): `WebPushSender`, `FcmSender`, `ApnsSender`. A sender never
 * throws for a provider answer: it maps it to a {@link SendOutcome}, and the
 * send processor turns that into a database update or a BullMQ retry.
 */

/** A decrypted address. Lives only in memory for one send; never logged. */
export type PushTarget =
  | { channel: 'webpush'; endpoint: string; p256dh: string; auth: string }
  | { channel: 'fcm'; token: string }
  | { channel: 'apns'; token: string };

export type SendOutcome =
  /** Delivered to the push service. */
  | { kind: 'sent' }
  /** The address is dead (unsubscribed, uninstalled, wrong app): delete it. */
  | { kind: 'prune'; reason: string }
  /** Transient (429, 5xx, network): BullMQ retries with backoff. */
  | { kind: 'retry'; reason: string; retryAfterMs?: number }
  /** Our credentials or config are wrong: count it; disable the address at 5. */
  | { kind: 'failed'; reason: string }
  /** Our payload is wrong (a bug): log it, don't retry, don't count it. */
  | { kind: 'drop'; reason: string };

export interface PushSender {
  readonly channel: PushChannel;
  /** False when the channel has no credentials: nothing is sent. */
  readonly enabled: boolean;
  send(target: PushTarget, content: PushContent): Promise<SendOutcome>;
}

/** Parse `Retry-After` (seconds or an HTTP date) into ms; capped at 10 min. */
export function retryAfterMs(
  header: string | string[] | null | undefined,
  now = Date.now(),
): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return undefined;
  const seconds = Number(raw);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - now;
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return Math.min(ms, 10 * 60_000);
}
