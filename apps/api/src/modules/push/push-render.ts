import type { PushContent } from './push-payload';

/**
 * Per-channel payload shapes (native-apps-brief §6.4, pwa-brief §6.6). Pure.
 * Every renderer copies only `PushContent` fields, so the money rule and the
 * no-PII rule of `push-payload.ts` carry over unchanged.
 */

/** Web Push: the Declarative Web Push JSON, encrypted aes128gcm by `web-push`. */
export interface RenderedWebPush {
  payload: string;
  options: {
    TTL: number;
    urgency: 'very-low' | 'low' | 'normal' | 'high';
    topic: string;
  };
}

export function renderWebPush(content: PushContent): RenderedWebPush {
  const body = {
    web_push: 8030,
    notification: {
      title: content.title,
      body: content.body,
      navigate: content.url,
      tag: content.tag,
      lang: content.lang ?? 'en',
      silent: false,
      ...(content.badge !== undefined && { app_badge: String(content.badge) }),
    },
    ocopus: {
      v: 1,
      event: content.kind,
      ...(content.data.businessId && { businessId: content.data.businessId }),
      ...(content.data.orderId && { orderId: content.data.orderId }),
      sentAt: content.sentAt,
    },
  };
  return {
    payload: JSON.stringify(body),
    options: {
      TTL: content.ttlSeconds,
      urgency: content.urgency,
      topic: content.topic,
    },
  };
}

/**
 * FCM HTTP v1 `messages:send` body. Notification messages, not data-only, so
 * Android shows them even when the app is killed (native-apps-brief §6.4);
 * `data` lets the app route the tap.
 */
export function renderFcm(
  content: PushContent,
  token: string,
): Record<string, unknown> {
  const high = content.timeSensitive || content.urgency === 'high';
  return {
    message: {
      token,
      notification: { title: content.title, body: content.body },
      data: { ...content.data, kind: content.kind },
      android: {
        priority: high ? 'HIGH' : 'NORMAL',
        ttl: `${content.ttlSeconds}s`,
        notification: {
          channel_id: content.androidChannel,
          tag: content.tag,
          ...(high && { notification_priority: 'PRIORITY_HIGH' }),
          ...(content.urgency !== 'low' && { default_sound: true }),
        },
      },
    },
  };
}

/** APNs (token auth, HTTP/2): headers and body for `POST /3/device/<token>`. */
export interface RenderedApns {
  headers: Record<string, string>;
  body: string;
}

export function renderApns(
  content: PushContent,
  bundleId: string,
): RenderedApns {
  const high = content.timeSensitive || content.urgency === 'high';
  const aps: Record<string, unknown> = {
    alert: { title: content.title, body: content.body },
    'thread-id': content.tag,
    'interruption-level': content.timeSensitive
      ? 'time-sensitive'
      : content.urgency === 'low'
        ? 'passive'
        : 'active',
  };
  if (content.urgency !== 'low') aps.sound = 'default';
  if (content.badge !== undefined) aps.badge = content.badge;
  const expiration = Math.floor(content.sentAt / 1000) + content.ttlSeconds;
  return {
    headers: {
      'apns-topic': bundleId,
      'apns-push-type': 'alert',
      'apns-priority': high ? '10' : '5',
      'apns-expiration': String(expiration),
      // ≤ 64 bytes; the topic is 22 characters.
      'apns-collapse-id': content.topic,
    },
    body: JSON.stringify({ aps, ...content.data, kind: content.kind }),
  };
}
