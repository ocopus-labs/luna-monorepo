import { createHash } from 'node:crypto';
import {
  PUSH_EVENTS,
  type AndroidNotificationChannelId,
  type GuestPushEvent,
  type PushEventKey,
  type PushUrgency,
} from '@ocopus/domain';
import { pick, type ServerLocale } from 'src/lib/i18n/locale';
import { PUSH_COPY, type PushCopy } from './push-copy';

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
  /**
   * `test` for the self-check, `cap_summary` for the cap's summary push,
   * `guest:<event>` for a guest's order update (CX10, `GuestPushEvent`).
   */
  kind: PushEventKey | 'test' | 'cap_summary' | `guest:${GuestPushEvent}`;
  /** The recipient's language (`en`, `hi`, `mr`): the copy's and Web Push `lang`. */
  lang: ServerLocale;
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

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Labels are safe to show but are still clipped (lock screens truncate
 * anyway). The fan-out's own "Table 4" takes the recipient's word for table.
 */
function tablePart(label: string | null | undefined, t: PushCopy): string {
  if (!label) return '';
  const own = /^Table (.+)$/.exec(label.trim());
  return clip(own ? t.table(own[1]) : label.trim(), 24);
}

function bizPath(b: PushBusinessRef, rest: string): string {
  return `/${encodeURIComponent(b.type)}/${encodeURIComponent(b.slug)}/${rest}`;
}

interface Copy {
  title: string;
  body: string;
  tag: string;
  topicSeed: string;
  path: string;
  badge?: number;
}

function copyFor(ctx: PushContext, locale: ServerLocale): Copy {
  const t = pick(PUSH_COPY, locale);
  const b = ctx.business;
  const order = ctx.orderLabel ? `#${clip(ctx.orderLabel, 12)}` : t.anOrder;
  const table = tablePart(ctx.tableLabel, t) || null;
  switch (ctx.event) {
    case 'qr_waiting': {
      const waiting = ctx.waitingCount ?? 1;
      const items = ctx.itemCount !== undefined ? t.items(ctx.itemCount) : '';
      return {
        title: t.qrTitle(table),
        body: t.qrBody(order, items, waiting),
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
      if (ctx.waitingMinutes) parts.push(t.waitingMinutes(ctx.waitingMinutes));
      else if (ctx.online) parts.push(t.onlineOrder);
      return {
        title: t.approvalTitle,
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
        title: t.readyTitle(table),
        body: t.readyBody(order),
        tag: `ready:${ctx.orderId ?? b.id}`,
        topicSeed: `ready:${ctx.orderId ?? b.id}`,
        path: ctx.orderId
          ? bizPath(b, `orders/${encodeURIComponent(ctx.orderId)}`)
          : bizPath(b, 'orders'),
      };
    case 'count_variance':
      return {
        title: t.countTitle(ctx.countNumber),
        body: t.countBody,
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
      const list = shown.join(', ') + (more > 0 ? t.more(more) : '');
      return {
        title: t.lowStockTitle,
        body: items.length
          ? t.lowStockBody(items.length, list)
          : t.lowStockNone,
        tag: `stock:${b.id}`,
        topicSeed: `stock:${b.id}`,
        path: bizPath(b, 'inventory?filter=low'),
      };
    }
    case 'waiter_call':
      return {
        title: t.requestTitle[ctx.requestKind ?? 'waiter'],
        body: t.callBody(table),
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
        title: t.summaryTitle,
        body: clip(b.name, 60),
        tag: `summary:${b.id}`,
        topicSeed: `summary:${b.id}`,
        path: bizPath(b, 'dashboard'),
      };
    case 'approval_request':
      // Never the discount or the amount (native-apps-brief §6.4): what is
      // being approved is shown in the app, after the biometric unlock.
      return {
        title: t.approvalRequestTitle,
        body: t.approvalRequestBody(clip(b.name, 40)),
        tag: `approve:${ctx.requestId ?? b.id}`,
        topicSeed: `approve:${ctx.requestId ?? b.id}`,
        path: bizPath(
          b,
          `owner${ctx.requestId ? `?approval=${encodeURIComponent(ctx.requestId)}` : ''}`,
        ),
      };
    case 'device_attention':
      return {
        title: t.deviceTitle,
        body: t.deviceBody(
          ctx.deviceName ? clip(ctx.deviceName, 40) : t.aDevice,
          ctx.deviceIssue ?? 'outbox_needs_review',
        ),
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

/**
 * The channel-neutral push for one event, in the recipient's language
 * (`locale`, default English). `origin` is `primaryFrontendUrl()`.
 */
export function buildPushContent(
  ctx: PushContext,
  origin: string,
  now: Date = new Date(),
  locale: ServerLocale = 'en',
): PushContent {
  const info = PUSH_EVENTS[ctx.event];
  const copy = copyFor(ctx, locale);
  return {
    kind: ctx.event,
    lang: locale,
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
  locale: ServerLocale = 'en',
): PushContent {
  const path = bizPath(business, 'orders');
  return {
    kind: 'cap_summary',
    lang: locale,
    title: clip(business.name, 60),
    body: pick(PUSH_COPY, locale).capBody(appName),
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
  locale: ServerLocale = 'en',
): PushContent {
  const t = pick(PUSH_COPY, locale);
  return {
    kind: 'test',
    lang: locale,
    title: t.testTitle,
    body: t.testBody(appName),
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
