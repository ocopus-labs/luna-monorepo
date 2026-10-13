import * as webpush from 'web-push';
import type { VapidCredentials } from '../config/push.config';
import type { PushContent } from '../push-payload';
import { renderWebPush } from '../push-render';
import {
  retryAfterMs,
  type PushSender,
  type PushTarget,
  type SendOutcome,
} from './push-sender';

/**
 * Web Push status → outcome (pwa-brief §6.1): 201 sent; 404/410 prune;
 * 413 our payload (no retry); 429/5xx retry; 400/401/403 VAPID or request
 * misconfiguration (count, disable at 5).
 */
export function mapWebPushStatus(
  status: number,
  retryAfter?: string | string[],
): SendOutcome {
  if (status >= 200 && status < 300) return { kind: 'sent' };
  if (status === 404 || status === 410)
    return { kind: 'prune', reason: `webpush ${status}` };
  if (status === 413)
    return { kind: 'drop', reason: 'webpush 413 payload too large' };
  if (status === 429 || status >= 500) {
    return {
      kind: 'retry',
      reason: `webpush ${status}`,
      retryAfterMs: retryAfterMs(retryAfter),
    };
  }
  return { kind: 'failed', reason: `webpush ${status}` };
}

type SendNotification = typeof webpush.sendNotification;

/** Standard Web Push with VAPID through `web-push` (MIT): JWT signing and aes128gcm. */
export class WebPushSender implements PushSender {
  readonly channel = 'webpush' as const;

  constructor(
    private readonly vapid: VapidCredentials | null,
    private readonly sendNotification: SendNotification = webpush.sendNotification,
  ) {}

  get enabled(): boolean {
    return !!this.vapid;
  }

  async send(target: PushTarget, content: PushContent): Promise<SendOutcome> {
    if (!this.vapid)
      return { kind: 'failed', reason: 'webpush not configured' };
    if (target.channel !== 'webpush')
      return { kind: 'drop', reason: 'not a webpush target' };
    const rendered = renderWebPush(content);
    try {
      const res = await this.sendNotification(
        {
          endpoint: target.endpoint,
          keys: { p256dh: target.p256dh, auth: target.auth },
        },
        rendered.payload,
        {
          ...rendered.options,
          vapidDetails: {
            subject: this.vapid.subject,
            publicKey: this.vapid.publicKey,
            privateKey: this.vapid.privateKey,
          },
          timeout: 10_000,
        },
      );
      return mapWebPushStatus(res.statusCode);
    } catch (err) {
      if (err instanceof webpush.WebPushError) {
        return mapWebPushStatus(err.statusCode, err.headers?.['retry-after']);
      }
      // Network, DNS, timeout: transient. Never echo the endpoint.
      return {
        kind: 'retry',
        reason: `webpush network ${(err as NodeJS.ErrnoException)?.code ?? 'error'}`,
      };
    }
  }
}
