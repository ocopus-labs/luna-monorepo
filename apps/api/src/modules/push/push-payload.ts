import { createHash } from 'node:crypto';
import {
  PUSH_EVENTS,
  type AndroidNotificationChannelId,
  type PushEventKey,
  type PushUrgency,
} from '@ocopus/domain';

/**
 * What a push says, for every channel (pwa-brief §6.2, §6.6; native-apps-brief
 * §6.4). Pure: the fan-out builds a {@link PushContext} from the database and
 * this turns it into channel-neutral {@link PushContent}; `push-render.ts`
 * shapes that per channel.
 *
 * **The money rule.** No payload carries an amount, for any role (lock
 * screens are public; STAFF never see totals), and no customer name, phone,
 * address, order items or notes (D-B7). It holds by construction: the
 * context type has no field that could hold one, and the fan-out copies only
 * the fields below out of the rows it reads. `push-payload.spec.ts` scans
 * every event's output against a fixture order full of both.
 */

export interface PushBusinessRef {
  id: string;
  name: string;
  /** The URL type segment (`restaurant`, `cafe`, …). */
  type: string;
  slug: string;
}

/** Every field the copy may use. Nothing else reaches a payload. */
export interface PushContext {
  event: PushEventKey;
  business: PushBusinessRef;
  /** E1–E3. */
  orderId?: string;
  /** The daily number staff call out (#41), else the order number's last part. */
  orderLabel?: string;
  /** "Table 4", "T4"; null for takeaway / online. */
  tableLabel?: string | null;
  itemCount?: number;
  /** E1: orders now waiting to accept (coalesced body). */
  waitingCount?: number;
  /** E2 escalation: minutes waited. */
  waitingMinutes?: number;
  /** E2: an online pickup/delivery order (vs a QR order still waiting). */
  online?: boolean;
  /** E4. */
  countId?: string;
  countNumber?: number;
  /** E5: catalogue item names (not PII). */
  lowItems?: string[];
  /** E6 (service request) and E8 (remote approval request). */
  requestId?: string;
  requestKind?: 'waiter' | 'bill' | 'water';
  /** E7. */
  businessDay?: string;
  /** E9. */
  deviceName?: string;
  deviceIssue?:
    | 'outbox_needs_review'
    | 'printer_offline'
    | 'app_too_old'
    | 'offline_over_limit';
}

export interface PushContent {
  /** `test` for the self-check, `cap_summary` for the cap's summary push. */
  kind: PushEventKey | 'test' | 'cap_summary';
  title: string;
  body: string;
  /** Replaces the displayed notification (tag / thread-id / collapse id). */
  tag: string;
  /** Replaces an undelivered push (RFC 8030 Topic, ≤ 32 base64url). */
  topic: string;
  ttlSeconds: number;
  urgency: PushUrgency;
  timeSensitive: boolean;
  androidChannel: AndroidNotificationChannelId;
  /** In-app path the tap opens (same as the web route). */
  path: string;
  /** `primaryFrontendUrl()` + path; Web Push's `navigate`. */
  url: string;
  /** Flat string map: FCM `data`, APNs custom keys, Web Push `ocopus`. */
  data: Record<string, string>;
  /** Web Push / iOS badge (E1: waiting count). */
  badge?: number;
  sentAt: number;
}

/** A short, stable, non-guessable-looking topic (RFC 8030 §5.4: ≤ 32 base64url). */
export function pushTopic(seed: string): string {
  return createHash('sha256').update(seed).digest('base64url').slice(0, 22);
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Labels are safe to show but are still clipped (lock screens truncate anyway). */
function tablePart(label: string | null | undefined): string {
  return label ? clip(label.trim(), 24) : '';
}

function bizPath(b: PushBusinessRef, rest: string): string {
  return `/${encodeURIComponent(b.type)}/${encodeURIComponent(b.slug)}/${rest}`;
}

const REQUEST_TITLES: Record<
  NonNullable<PushContext['requestKind']>,
  string
> = {
  waiter: 'Table needs staff',
  bill: 'Bill requested',
  water: 'Water requested',
};

const DEVICE_BODIES: Record<NonNullable<PushContext['deviceIssue']>, string> = {
  outbox_needs_review: 'has sales that need review before they sync.',
  printer_offline: 'lost its printer more than 5 minutes ago.',
  app_too_old: 'runs an app version that is too old to keep working.',
  offline_over_limit:
    'synced an offline discount or approval outside its limits. Check Offline review.',
};

interface Copy {
  title: string;
  body: string;
  tag: string;
  topicSeed: string;
  path: string;
  badge?: number;
}

function copyFor(ctx: PushContext): Copy {
  const b = ctx.business;
  const order = ctx.orderLabel ? `#${clip(ctx.orderLabel, 12)}` : 'An order';
  const table = tablePart(ctx.tableLabel);
  switch (ctx.event) {
    case 'qr_waiting': {
      const waiting = ctx.waitingCount ?? 1;
      const items =
        ctx.itemCount !== undefined
          ? ` · ${plural(ctx.itemCount, 'item')}`
          : '';
      const queue =
        waiting > 1
          ? ` ${waiting} orders waiting to accept.`
          : ' Waiting to accept.';
      return {
        title: table ? `QR order · ${table}` : 'QR order',
        body: `${order}${items}.${queue}`,
        tag: `qr-waiting:${b.id}`,
        topicSeed: `qr:${b.id}`,
        path: bizPath(
          b,
          `orders/pending-approval${ctx.orderId ? `?focus=${encodeURIComponent(ctx.orderId)}` : ''}`,
        ),
        badge: waiting,
      };
    }
    case 'manager_approval': {
      const parts = [order];
      if (table) parts.push(table);
      if (ctx.waitingMinutes)
        parts.push(`waiting ${plural(ctx.waitingMinutes, 'min', 'min')}`);
      else if (ctx.online) parts.push('online order');
      return {
        title: 'Waiting for a manager',
        body: parts.join(' · '),
        tag: `approval:${ctx.orderId ?? b.id}`,
        topicSeed: `approval:${ctx.orderId ?? b.id}`,
        path: bizPath(
          b,
          `orders/pending-approval${ctx.orderId ? `?focus=${encodeURIComponent(ctx.orderId)}` : ''}`,
        ),
      };
    }
    case 'order_ready':
      return {
        title: table ? `Ready to serve · ${table}` : 'Ready to serve',
        body: `${order} is ready at the pass.`,
        tag: `ready:${ctx.orderId ?? b.id}`,
        topicSeed: `ready:${ctx.orderId ?? b.id}`,
        path: ctx.orderId
          ? bizPath(b, `orders/${encodeURIComponent(ctx.orderId)}`)
          : bizPath(b, 'orders'),
      };
    case 'count_variance':
      return {
        title:
          ctx.countNumber !== undefined
            ? `Count C-${ctx.countNumber} posted`
            : 'Stock count posted',
        body: 'Its variance is over your alert limit. Open the variance report.',
        tag: `count:${ctx.countId ?? b.id}`,
        topicSeed: `count:${ctx.countId ?? b.id}`,
        path: bizPath(
          b,
          `inventory/variance${ctx.countId ? `?count=${encodeURIComponent(ctx.countId)}` : ''}`,
        ),
      };
    case 'low_stock': {
      const items = (ctx.lowItems ?? [])
        .map((n) => clip(n.trim(), 24))
        .filter(Boolean);
      const shown = items.slice(0, 2);
      const more = items.length - shown.length;
      const list = shown.join(', ') + (more > 0 ? `, +${more}` : '');
      return {
        title: 'Low stock',
        body: items.length
          ? `${plural(items.length, 'item is', 'items are')} low: ${list}.`
          : 'Some items are running low.',
        tag: `stock:${b.id}`,
        topicSeed: `stock:${b.id}`,
        path: bizPath(b, 'inventory?filter=low'),
      };
    }
    case 'waiter_call':
      return {
        title: REQUEST_TITLES[ctx.requestKind ?? 'waiter'],
        body: table
          ? `${table} is asking for you.`
          : 'A table is asking for you.',
        tag: `call:${ctx.requestId ?? b.id}`,
        topicSeed: `call:${ctx.requestId ?? b.id}`,
        path: bizPath(
          b,
          `tables${ctx.requestId ? `?call=${encodeURIComponent(ctx.requestId)}` : ''}`,
        ),
      };
    case 'daily_summary':
      // The lock-screen text never carries figures (native-apps-brief §6.4).
      return {
        title: "Yesterday's summary is ready",
        body: clip(b.name, 60),
        tag: `summary:${b.id}`,
        topicSeed: `summary:${b.id}`,
        path: bizPath(b, 'dashboard'),
      };
    case 'approval_request':
      // Never the discount or the amount (native-apps-brief §6.4): what is
      // being approved is shown in the app, after the biometric unlock.
      return {
        title: 'Approval requested',
        body: `A till at ${clip(b.name, 40)} is waiting for your approval.`,
        tag: `approve:${ctx.requestId ?? b.id}`,
        topicSeed: `approve:${ctx.requestId ?? b.id}`,
        path: bizPath(
          b,
          `owner${ctx.requestId ? `?approval=${encodeURIComponent(ctx.requestId)}` : ''}`,
        ),
      };
    case 'device_attention':
      return {
        title: 'A device needs attention',
        body: `${ctx.deviceName ? clip(ctx.deviceName, 40) : 'A device'} ${DEVICE_BODIES[ctx.deviceIssue ?? 'outbox_needs_review']}`,
        tag: `device:${b.id}`,
        topicSeed: `device:${b.id}`,
        path: bizPath(
          b,
          ctx.deviceIssue === 'offline_over_limit'
            ? 'orders/offline-review'
            : 'settings/devices',
        ),
      };
  }
}

/** The channel-neutral push for one event. `origin` is `primaryFrontendUrl()`. */
export function buildPushContent(
  ctx: PushContext,
  origin: string,
  now: Date = new Date(),
): PushContent {
  const info = PUSH_EVENTS[ctx.event];
  const copy = copyFor(ctx);
  return {
    kind: ctx.event,
    title: copy.title,
    body: copy.body,
    tag: copy.tag,
    topic: pushTopic(copy.topicSeed),
    ttlSeconds: info.ttlSeconds,
    urgency: info.urgency,
    timeSensitive: info.timeSensitive,
    androidChannel: info.androidChannel,
    path: copy.path,
    url: `${origin.replace(/\/$/, '')}${copy.path}`,
    data: {
      v: '1',
      event: ctx.event,
      businessId: ctx.business.id,
      ...(ctx.orderId && { orderId: ctx.orderId }),
      url: copy.path,
    },
    ...(copy.badge !== undefined && { badge: copy.badge }),
    sentAt: now.getTime(),
  };
}

/**
 * The per-user cap's single summary (pwa-brief §6.3 step 6): sent instead of
 * the first push over the hourly cap; the rest of the hour is dropped.
 */
export function buildCapSummaryContent(
  business: PushBusinessRef,
  appName: string,
  origin: string,
  now: Date = new Date(),
): PushContent {
  const path = bizPath(business, 'orders');
  return {
    kind: 'cap_summary',
    title: clip(business.name, 60),
    body: `More alerts are waiting. Open ${appName} to see them.`,
    tag: `cap:${business.id}`,
    topic: pushTopic(`cap:${business.id}`),
    ttlSeconds: 3600,
    urgency: 'normal',
    timeSensitive: false,
    androidChannel: 'orders',
    path,
    url: `${origin.replace(/\/$/, '')}${path}`,
    data: { v: '1', event: 'cap_summary', businessId: business.id, url: path },
    sentAt: now.getTime(),
  };
}

/** The `/test` self-check: no business data at all. */
export function buildTestContent(
  appName: string,
  origin: string,
  now: Date = new Date(),
): PushContent {
  return {
    kind: 'test',
    title: 'Test alert',
    body: `Alerts are working on this device. (${appName})`,
    tag: 'test',
    topic: pushTopic(`test:${now.getTime()}`),
    ttlSeconds: 300,
    urgency: 'normal',
    timeSensitive: false,
    androidChannel: 'device',
    path: '/dashboard',
    url: `${origin.replace(/\/$/, '')}/dashboard`,
    data: { v: '1', event: 'test', url: '/dashboard' },
    sentAt: now.getTime(),
  };
}
