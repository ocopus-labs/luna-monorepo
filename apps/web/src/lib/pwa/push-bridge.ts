/**
 * The page side of the service worker's push messages (pwa-brief §6.6,
 * PUSH-06). Started once by `PwaRoot` in the web build:
 *
 * - `navigate` (a notification click): `goto()` the deep link, keeping SPA
 *   state such as a POS cart, and answer on the message port so the worker
 *   doesn't navigate the window itself. Only same-origin paths are followed;
 *   the layouts then check the session and the business membership.
 * - `push` (a push for the business on screen while it's focused): handed
 *   to subscribers. `ApprovalAlerts` refreshes its waiting count, which
 *   toasts and chimes once per new order however many signals arrive
 *   (socket, poll, push).
 * - `push-subscription-change`: the push service rotated the endpoint; the
 *   page re-registers with its full device details.
 */

export interface PushPageMessage {
  type: 'push';
  event?: string;
  businessId?: string;
  orderId?: string;
  sentAt?: number;
}

const listeners = new Set<(message: PushPageMessage) => void>();

/** Listen for pushes the worker forwards to this page; returns the unsubscribe. */
export function onPushMessage(listener: (message: PushPageMessage) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A same-origin path to `goto()`, or null for anything else. */
export function navigablePath(url: unknown, origin: string): string | null {
  if (typeof url !== 'string' || url.length > 1024) return null;
  try {
    const parsed = new URL(url, origin);
    if (parsed.origin !== origin) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

export interface PushBridgeDeps {
  navigate(path: string): Promise<unknown>;
  resubscribe(): void;
}

/**
 * Handle one worker message. Exported for tests; the listener below calls it.
 */
export function handleWorkerMessage(
  data: unknown,
  port: MessagePort | undefined,
  origin: string,
  deps: PushBridgeDeps,
): void {
  const message = data as { type?: unknown; url?: unknown } | null;
  if (!message || typeof message.type !== 'string') return;
  if (message.type === 'navigate') {
    const path = navigablePath(message.url, origin);
    if (!path) {
      port?.postMessage({ ok: false });
      return;
    }
    // Answer first: the worker only needs to know the page took it.
    port?.postMessage({ ok: true });
    void deps.navigate(path);
    return;
  }
  if (message.type === 'push') {
    for (const listener of listeners) {
      try {
        listener(message as PushPageMessage);
      } catch {
        /* one listener never breaks another */
      }
    }
    return;
  }
  if (message.type === 'push-subscription-change') deps.resubscribe();
}

let started = false;

export function startPushBridge(deps: PushBridgeDeps): void {
  if (started || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  started = true;
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
    // Only our own worker talks to us.
    if (event.origin && event.origin !== location.origin) return;
    handleWorkerMessage(event.data, event.ports[0], location.origin, deps);
  });
}
