import type { PushEventKey } from '@ocopus/domain';
import type { DeviceAttentionIssue } from 'src/lib/events/push.events';
import type { PushContent } from './push-payload';

/**
 * The two push queues (pwa-brief §6.1, renamed per native-apps-brief §6.2):
 *
 * - `push-fanout`: one job per domain event (`{event, businessId, …}`), with
 *   a job id per event so a duplicate emit is a no-op. Resolves recipients,
 *   applies the caps and queues one send per device.
 * - `push-send`: one job per device. Carries the subscription id and the
 *   rendered content, never the endpoint or token (those stay encrypted in
 *   Postgres, not in Redis).
 */
export const PUSH_FANOUT_QUEUE = 'push-fanout';
export const PUSH_SEND_QUEUE = 'push-send';

export interface PushFanoutJob {
  event: PushEventKey;
  businessId: string;
  orderId?: string;
  /** Who caused it: never told (self-suppression). */
  actorUserId?: string | null;
  /** E2: the 3-minute escalation of a still-waiting QR order. */
  escalation?: boolean;
  countId?: string;
  requestId?: string;
  businessDay?: string;
  deviceId?: string;
  deviceIssue?: DeviceAttentionIssue;
}

export interface PushSendJob {
  subscriptionId: string;
  /** The user the fan-out resolved; a subscription transferred since is skipped. */
  userId: string;
  businessId: string | null;
  content: PushContent;
}

/** BullMQ 6 rejects `:` in a custom id and a bare integer; `-` joins, `:` → `_`. */
export function pushJobId(...parts: (string | number)[]): string {
  return ['push', ...parts].join('-').replace(/:/g, '_');
}

export function escalationJobId(orderId: string): string {
  return pushJobId('e2esc', orderId);
}
