import { describePushDevice } from './push-device';

/**
 * The service worker's Web Push handlers (pwa-brief §6.6, PUSH-06): `push`,
 * `notificationclick` and `pushsubscriptionchange`. The logic lives here,
 * over a small {@link PushWorker} interface, so it is unit-tested with fakes;
 * `src/service-worker.ts` only wires the events to it.
 *
 * The payload is the Declarative Web Push JSON the API renders
 * (`push-render.ts`): a title, a body, the deep link, a tag and an optional
 * badge. It never carries money or customer data (native-apps-brief §6.4),
 * and nothing here adds any: the worker shows what the server sent, or a
 * generic line when the payload can't be read.
 */

/** Our part of the payload: what the page needs to dedupe and route. */
export interface PushMeta {
  v?: number;
  event?: string;
  businessId?: string;
  orderId?: string;
  sentAt?: number;
}

export interface ParsedPush {
  title: string;
  options: {
    body: string;
    tag?: string;
    lang: string;
    timestamp?: number;
    data: PushMeta & { url: string };
  };
  badge: number | null;
  meta: PushMeta;
}

const MAX_TEXT = 200;

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * Read a push message. Anything unreadable still shows a notification ("New
 * alert. Open {app}."): a push that shows nothing costs the site its
 * permission in Chrome, and silently dropping an alert is worse.
 */
export function parsePushPayload(raw: unknown, appName: string, origin: string): ParsedPush {
  const fallback: ParsedPush = {
    title: 'New alert',
    options: { body: `Open ${appName}.`, lang: 'en', data: { url: `${origin}/launch` } },
    badge: null,
    meta: {},
  };
  if (!raw || typeof raw !== 'object') return fallback;
  const n = (raw as { notification?: Record<string, unknown> }).notification;
  if (!n || typeof n !== 'object') return fallback;
  const title = text(n.title, 120);
  if (!title) return fallback;
  const rawMeta = (raw as { ocopus?: Record<string, unknown> }).ocopus ?? {};
  const meta: PushMeta = {
    ...(typeof rawMeta.v === 'number' && { v: rawMeta.v }),
    ...(text(rawMeta.event, 40) && { event: text(rawMeta.event, 40) }),
    ...(text(rawMeta.businessId, 64) && { businessId: text(rawMeta.businessId, 64) }),
    ...(text(rawMeta.orderId, 64) && { orderId: text(rawMeta.orderId, 64) }),
    ...(typeof rawMeta.sentAt === 'number' && { sentAt: rawMeta.sentAt }),
  };
  const badgeValue = Number(n.app_badge);
  return {
    title,
    options: {
      body: text(n.body),
      ...(text(n.tag, 100) && { tag: text(n.tag, 100) }),
      lang: text(n.lang, 10) || 'en',
      ...(meta.sentAt !== undefined && { timestamp: meta.sentAt }),
      data: { ...meta, url: clickTarget(n.navigate, origin) },
    },
    badge: Number.isInteger(badgeValue) && badgeValue >= 0 ? badgeValue : null,
    meta,
  };
}

/**
 * The URL a click opens: the payload's deep link when it is on our origin,
 * else `/launch` (§6.6). A crafted payload can't send the app elsewhere; the
 * page then checks the session and membership as on any navigation.
 */
export function clickTarget(value: unknown, origin: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) {
    return `${origin}/launch`;
  }
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || !/^https?:$/.test(url.protocol)) return `${origin}/launch`;
    return url.href;
  } catch {
    return `${origin}/launch`;
  }
}

/** `/<type>/<slug>` of a deep link, or null (account and admin links). */
export function tenantPrefix(url: string): string | null {
  try {
    const [type, slug] = new URL(url).pathname.split('/').filter(Boolean);
    if (!type || !slug || type === 'dashboard' || type === 'admin') return null;
    return `/${type}/${slug}`;
  } catch {
    return null;
  }
}

/** A window client as the handlers see it. */
export interface PushWindow {
  url: string;
  focused: boolean;
  visibilityState: string;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  focus(): Promise<unknown>;
  navigate(url: string): Promise<unknown>;
}

/** The slice of `ServiceWorkerGlobalScope` the handlers use. */
export interface PushWorker {
  origin: string;
  appName: string;
  windows(): Promise<PushWindow[]>;
  showNotification(title: string, options: Record<string, unknown>): Promise<void>;
  openWindow(url: string): Promise<unknown>;
  setAppBadge?(count: number): Promise<void>;
  clearAppBadge?(): Promise<void>;
  /** Ask a page to `goto()`; resolves true when it answers in time. */
  askToNavigate(client: PushWindow, url: string, timeoutMs: number): Promise<boolean>;
}

/**
 * The open window that is "in app" for this push: focused, visible and on a
 * page of the same business (§6.6 step 2). Then the notification is silent
 * and the page shows its own toast and chime instead.
 */
export function inAppWindow(windows: PushWindow[], deepLink: string): PushWindow | null {
  const prefix = tenantPrefix(deepLink);
  if (!prefix) return null;
  return (
    windows.find((w) => {
      if (!w.focused || w.visibilityState !== 'visible') return false;
      try {
        const path = new URL(w.url).pathname;
        return path === prefix || path.startsWith(`${prefix}/`);
      } catch {
        return false;
      }
    }) ?? null
  );
}

/** `push` (§6.6). Always shows a notification. */
export async function handlePush(worker: PushWorker, raw: unknown): Promise<void> {
  const push = parsePushPayload(raw, worker.appName, worker.origin);
  const windows = await worker.windows().catch(() => [] as PushWindow[]);
  const inApp = inAppWindow(windows, push.options.data.url);
  await worker.showNotification(push.title, {
    ...push.options,
    // Re-alert when a tag (the waiting-orders count) is replaced.
    renotify: !!push.options.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/monochrome-96.png',
    silent: !!inApp,
  });
  if (inApp) {
    try {
      inApp.postMessage({ type: 'push', ...push.meta });
    } catch {
      /* the page went away */
    }
  }
  if (push.badge !== null) {
    if (push.badge > 0) await worker.setAppBadge?.(push.badge).catch(() => undefined);
    else await worker.clearAppBadge?.().catch(() => undefined);
  }
}

/** How long the page has to answer a `navigate` before the worker navigates it (§6.6). */
export const NAVIGATE_ANSWER_MS = 1000;

/** `notificationclick` (§6.6). */
export async function handleNotificationClick(
  worker: PushWorker,
  data: unknown,
): Promise<void> {
  const url = clickTarget((data as { url?: unknown } | null)?.url, worker.origin);
  const windows = await worker.windows().catch(() => [] as PushWindow[]);
  const prefix = tenantPrefix(url);
  // The best window: one on the same business, else any of ours.
  const target =
    windows.find((w) => {
      if (!prefix) return false;
      try {
        const path = new URL(w.url).pathname;
        return path === prefix || path.startsWith(`${prefix}/`);
      } catch {
        return false;
      }
    }) ?? windows[0];
  if (target) {
    // `focus()` is only allowed from a real click; a refusal doesn't stop
    // the navigation.
    await target.focus().catch(() => undefined);
    // The page `goto()`s, keeping SPA state (a POS cart); if it doesn't
    // answer in time, the worker navigates the window itself.
    const answered = await worker
      .askToNavigate(target, url, NAVIGATE_ANSWER_MS)
      .catch(() => false);
    if (!answered) await target.navigate(url).catch(() => worker.openWindow(url));
    return;
  }
  await worker.openWindow(url);
}

/** The subset of a `PushSubscription` the change handler needs. */
export interface WorkerSubscription {
  endpoint: string;
  toJSON(): { endpoint?: string; expirationTime?: number | null; keys?: Record<string, string> };
  options?: { applicationServerKey?: ArrayBuffer | null };
}

export interface SubscriptionChangeDeps {
  windows(): Promise<PushWindow[]>;
  subscribe(applicationServerKey: ArrayBuffer): Promise<WorkerSubscription>;
  /** `PUT /api/v1/push/subscriptions` on our origin with the session cookie. */
  put(body: Record<string, unknown>): Promise<boolean>;
  userAgent: string;
}

/**
 * `pushsubscriptionchange` (§6.6; Firefox fires it, others rarely): get the
 * new subscription, then tell the server, moving the old row (and its
 * per-business preferences) with `previousEndpoint`. An open page does it
 * with its full device details; with none open the worker does it on our
 * origin. If that fails (a cross-origin API, an expired session), the page
 * does it on the next start (§6.7).
 */
export async function handleSubscriptionChange(
  deps: SubscriptionChangeDeps,
  oldSubscription: WorkerSubscription | null,
  newSubscription: WorkerSubscription | null,
): Promise<'page' | 'worker' | 'failed' | 'nothing'> {
  let next = newSubscription;
  const key = oldSubscription?.options?.applicationServerKey ?? null;
  if (!next && key) next = await deps.subscribe(key).catch(() => null);
  if (!next) return 'nothing';
  const previousEndpoint = oldSubscription?.endpoint;
  const windows = await deps.windows().catch(() => [] as PushWindow[]);
  if (windows.length) {
    for (const w of windows) {
      try {
        // The page re-registers from its own stored endpoint; the old one
        // (a capability URL) isn't passed around.
        w.postMessage({ type: 'push-subscription-change' });
      } catch {
        /* gone */
      }
    }
    return 'page';
  }
  const json = next.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return 'failed';
  const device = describePushDevice({ userAgent: deps.userAgent });
  const ok = await deps
    .put({
      channel: 'webpush',
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      expirationTime: json.expirationTime ?? null,
      deviceLabel: device.label,
      platform: device.platform,
      browser: device.browser,
      standalone: false,
      ...(previousEndpoint && previousEndpoint !== json.endpoint && { previousEndpoint }),
    })
    .catch(() => false);
  return ok ? 'worker' : 'failed';
}
