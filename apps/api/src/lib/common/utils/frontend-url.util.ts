/**
 * `FRONTEND_URL` may hold a comma-separated list of origins so that a single
 * backend can serve several frontends (local dev, a tunnel, production).
 *
 * That list shape is only meaningful where a *set* of origins is expected —
 * CORS allowlists, Better Auth `trustedOrigins`, Socket.IO origins. Everywhere
 * that builds a user-facing link needs exactly one URL, and interpolating the
 * raw env var there produces a broken address like
 * `http://localhost:5173,https://app.example.com/reset-password?token=…`.
 *
 * Use `frontendOrigins()` for allowlists and `primaryFrontendUrl()` for links.
 */

const DEFAULT_FRONTEND_URL = 'http://localhost:5173';

/**
 * Every configured frontend origin, in declaration order.
 *
 * Blank entries and stray whitespace are dropped, so `"a, ,b,"` yields
 * `['a', 'b']` — an empty string in a CORS allowlist would otherwise be
 * compared against real origins.
 */
export function frontendOrigins(): string[] {
  const origins = originList(process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL);
  return origins.length > 0 ? origins : [DEFAULT_FRONTEND_URL];
}

function originList(raw: string): string[] {
  return raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

/**
 * The marketing site's origins (`MARKETING_URL`, comma-separated; none by
 * default). Deliberately separate from `FRONTEND_URL`: these origins may
 * only read the anonymous plan list over CORS, without credentials
 * (`corsOptionsFor`). They are not Better Auth trusted origins and don't
 * pass `isFrontendUrl`.
 */
export function marketingOrigins(): string[] {
  return originList(process.env.MARKETING_URL ?? '');
}

/**
 * The native app shells' origins (`NATIVE_APP_ORIGINS`, comma-separated; none
 * by default): Tauri (`https://tauri.localhost`, `http://tauri.localhost`,
 * `tauri://localhost`) and Capacitor (`https://localhost` on Android,
 * `capacitor://localhost` on iOS). An explicit allow-list: wildcards are
 * dropped, never honoured.
 *
 * These origins get uncredentialed CORS, Better Auth trusted-origin status
 * and the Socket.IO allow-list **only on requests a registered device signed**
 * (TAURI-03, native-apps-brief §4.2). They never become cookie-trusted
 * origins and don't pass `isFrontendUrl`. An origin also listed in
 * `FRONTEND_URL` is dropped here, so it keeps exactly the web rules.
 */
export function nativeAppOrigins(): string[] {
  const web = new Set(frontendOrigins());
  return originList(process.env.NATIVE_APP_ORIGINS ?? '').filter(
    (origin) => !origin.includes('*') && origin !== 'null' && !web.has(origin),
  );
}

/**
 * The canonical frontend URL — the first configured origin, without a trailing
 * slash. Use this for anything interpolated into a link (emails, QR codes,
 * payment return URLs), never `process.env.FRONTEND_URL` directly.
 *
 * List order is therefore significant: put the public origin first.
 */
export function primaryFrontendUrl(): string {
  return frontendOrigins()[0];
}

/**
 * True when `url` is an absolute http(s) URL on one of the configured frontend
 * origins. Use it for any client-supplied redirect target (a payment
 * `returnUrl`, an OAuth callback) so the API can't be used as an open
 * redirect. Compares parsed origins, so `https://app.example.com.evil.test`
 * and `https://user@evil.test` don't pass for `https://app.example.com`.
 */
export function isFrontendUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  return frontendOrigins().some((origin) => {
    try {
      return new URL(origin).origin === parsed.origin;
    } catch {
      return false;
    }
  });
}

/**
 * The guest origin (PR D1, domains-plan §3): where table QR ordering, online
 * ordering and tracking live, a registrable domain of its own (placeholder
 * `https://luna.menu`), from `GUEST_ORIGIN`. Unset (development, the
 * preview): {@link primaryFrontendUrl}, so every guest link stays on the one
 * app origin exactly as before. No trailing slash.
 */
export function guestOrigin(): string {
  const configured = originList(process.env.GUEST_ORIGIN ?? '')[0];
  return configured ?? primaryFrontendUrl();
}

/**
 * Whether a separate guest origin is configured (`GUEST_ORIGIN`). Only there
 * do the short token links (`/r/<token>`, `/track/<token>`) route: on a
 * single origin `/r/…` is a staff path, so links use the app's own route
 * (`/rider/<token>`).
 */
export function guestOriginConfigured(): boolean {
  return originList(process.env.GUEST_ORIGIN ?? '').length > 0;
}

/** The rider link (CX7) for a token: `/r/<token>` on the guest host, else `/rider/<token>`. */
export function riderLinkUrl(token: string): string {
  return `${guestOrigin()}${guestOriginConfigured() ? '/r/' : '/rider/'}${token}`;
}

/**
 * The order tracker for a token (CX10 emails and push): `/track/<token>` on
 * the guest host, else the app's `/order/track/<token>`.
 */
export function guestTrackUrl(token: string): string {
  return `${guestOrigin()}${guestOriginConfigured() ? '/track/' : '/order/track/'}${encodeURIComponent(token)}`;
}

/**
 * The online booking tracker for a token (CX11): `/b/<token>` on the guest
 * host, else the app's `/booking/<token>`.
 */
export function guestBookingUrl(token: string): string {
  return `${guestOrigin()}${guestOriginConfigured() ? '/b/' : '/booking/'}${encodeURIComponent(token)}`;
}

/**
 * A business's guest booking page (CX11/CX12, Settings › Online bookings
 * shares it): `/<slug>/book` on the guest host, else `/order-online/<slug>/book`.
 */
export function guestBookingPageUrl(slug: string): string {
  const s = encodeURIComponent(slug);
  return `${guestOrigin()}${guestOriginConfigured() ? `/${s}/book` : `/order-online/${s}/book`}`;
}

/**
 * A customer's statement link (RX-69): `/s/<token>` on the guest host, else
 * the app's `/statement/<token>`.
 */
export function guestStatementUrl(token: string): string {
  return `${guestOrigin()}${guestOriginConfigured() ? '/s/' : '/statement/'}${encodeURIComponent(token)}`;
}

/**
 * An estimate's public link (RX-70): `/e/<token>` on the guest host, else
 * the app's `/estimate/<token>`.
 */
export function guestEstimateUrl(token: string): string {
  return `${guestOrigin()}${guestOriginConfigured() ? '/e/' : '/estimate/'}${encodeURIComponent(token)}`;
}

/** The printable receipt / tax invoice behind a tracking token (CX4 page). */
export function guestReceiptUrl(token: string): string {
  return `${guestTrackUrl(token)}/receipt`;
}

/** The global account's page on the guest host (`/account/<section>`). */
export function guestAccountUrl(section?: string): string {
  return `${guestOrigin()}/account${section ? `/${section}` : ''}`;
}

/**
 * True when `url` is on a frontend origin or the guest origin. For return
 * addresses a guest page hands us (a payment `returnUrl`): the guest pages
 * may run on either. Same parsing rules as {@link isFrontendUrl}.
 */
export function isGuestFacingUrl(url: string): boolean {
  if (isFrontendUrl(url)) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password) return false;
  try {
    return new URL(guestOrigin()).origin === parsed.origin;
  } catch {
    return false;
  }
}
