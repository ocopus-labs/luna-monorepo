/**
 * Pure decisions for native push (NAT-02, native-apps-brief §6.4/§6.6), kept
 * apart from `push.ts` so they're unit-tested and pull no Capacitor import
 * into the web bundle.
 */

/** Longest in-app path a notification may open. */
const MAX_PATH = 512;

/**
 * The in-app path a tapped notification opens: the `url` the server put in
 * `data` (a path we own, e.g. `/restaurant/spice-route/orders/pending-approval?focus=…`).
 * Anything that isn't a same-app absolute path (another origin, a
 * protocol-relative `//host`, a `javascript:` URL, a backslash trick) is
 * refused, so a crafted payload can't steer the WebView elsewhere. The
 * protected layout then checks the session (→ `/login?returnTo=`) and the
 * tenant layout the business membership.
 */
export function pushTapPath(data: unknown): string | null {
  const url = (data as { url?: unknown } | null | undefined)?.url;
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_PATH) return null;
  if (!url.startsWith('/') || url.startsWith('//') || url.includes('\\')) return null;
  try {
    const parsed = new URL(url, 'https://app.invalid');
    if (parsed.origin !== 'https://app.invalid') return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/** Events the open business screen already announces itself (socket toast + chime). */
const ANNOUNCED_IN_APP = new Set(['qr_waiting', 'manager_approval', 'waiter_call']);

export type ForegroundPushAction =
  { kind: 'none' } | { kind: 'toast'; title: string; body: string; path: string | null };

/**
 * A push that arrives while the app is open (D-B8 for native): Android shows
 * nothing by itself, so the app shows an in-app toast with "Open". New QR
 * orders and table calls for the business on screen are skipped: its
 * approval and call alerts already toast and chime from the socket, and two
 * toasts for one order is noise.
 */
export function foregroundPushAction(
  notification: { title?: string | null; body?: string | null; data?: unknown },
  currentBusinessId: string | null,
): ForegroundPushAction {
  const data = (notification.data ?? {}) as { event?: unknown; businessId?: unknown };
  if (
    typeof data.event === 'string' &&
    ANNOUNCED_IN_APP.has(data.event) &&
    currentBusinessId !== null &&
    data.businessId === currentBusinessId
  ) {
    return { kind: 'none' };
  }
  const title = notification.title?.trim();
  if (!title) return { kind: 'none' };
  return {
    kind: 'toast',
    title,
    body: notification.body?.trim() ?? '',
    path: pushTapPath(notification.data),
  };
}

/**
 * "A useful moment" to ask for notification permission (native-apps-brief
 * §6.6) when the device has no mode yet: never on first launch, only once
 * the person is on a screen where order alerts obviously matter (orders,
 * POS, tables, the dashboard). With a mode (NAT-04) the moment is the
 * mode's own: `promptOnNavigation` in `$lib/device/mode`.
 */
export function isAlertMoment(pathname: string): boolean {
  const segments = pathname.split('/').filter(Boolean);
  // /<type>/<slug>/<area>/…
  const area = segments[2];
  return area === 'orders' || area === 'pos' || area === 'tables' || area === 'dashboard';
}
