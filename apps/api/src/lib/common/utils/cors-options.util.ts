import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import {
  APP_VERSION_HEADER,
  CLIENT_HEADER,
  DEVICE_HEADERS,
  TWO_FACTOR_PENDING_HEADER,
} from '@ocopus/domain';
import {
  frontendOrigins,
  marketingOrigins,
  nativeAppOrigins,
} from './frontend-url.util';

/**
 * Routes a marketing origin may call cross-origin (MKT-OPS-1): the public
 * plan list the marketing site revalidates its prices from.
 */
export const MARKETING_CORS_PATHS: readonly string[] = [
  '/api/v1/subscription/plans',
];
const MARKETING_CORS_METHODS = ['GET', 'OPTIONS'];

export interface CorsRequestLike {
  method?: string;
  /** Express `originalUrl` (path + query) or the raw `url`. */
  originalUrl?: string;
  url?: string;
  headers: {
    origin?: string | string[];
    'access-control-request-headers'?: string | string[];
    [name: string]: string | string[] | undefined;
  };
}

/**
 * Headers a device-signed request may send (TAURI-03), plus the app build
 * (`x-ocopus-client`, tauri-offline-brief §3.12; NAT-03 sends it from the
 * Android app). The API doesn't act on the build yet (no minimum version or
 * 426), but a header missing here would fail every preflight.
 */
const DEVICE_ALLOWED_HEADERS = [
  'authorization',
  'content-type',
  'idempotency-key',
  CLIENT_HEADER,
  // CAT-9: the client's wire level (`GET …/menu` masks variants below it).
  APP_VERSION_HEADER,
  // The sealed pending second factor on a 2FA code step (two-factor-carry.ts).
  TWO_FACTOR_PENDING_HEADER,
  ...Object.values(DEVICE_HEADERS),
];
/**
 * Response headers a native app must read: the session token and device id
 * after a sign-in, the sealed pending second factor after a 2FA password
 * step, and an export's file name (the app saves downloads itself).
 */
const DEVICE_EXPOSED_HEADERS = [
  'date',
  'set-auth-token',
  'x-ocopus-device-id',
  TWO_FACTOR_PENDING_HEADER,
  'content-disposition',
];

/**
 * `Date` is not a CORS-safelisted response header, so a cross-origin client
 * can't read it unless it is exposed. The read layer estimates clock skew
 * from it (read-layer-brief §5.4, BE-READ-01).
 */
const WEB_EXPOSED_HEADERS = ['date'];

/**
 * Whether a request (or its preflight) is device-signed: it carries, or
 * announces, `x-ocopus-device-sig`. The middleware verifies the signature
 * itself; CORS only decides whether the browser may read the answer.
 */
function isDeviceRequest(req: CorsRequestLike): boolean {
  const first = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v.join(',') : (v ?? '');
  if (first(req.headers[DEVICE_HEADERS.signature])) return true;
  if ((req.method ?? '').toUpperCase() !== 'OPTIONS') return false;
  return first(req.headers['access-control-request-headers'])
    .toLowerCase()
    .split(',')
    .map((h) => h.trim())
    .includes(DEVICE_HEADERS.signature);
}

/**
 * Per-request CORS options (`app.enableCors` delegate). A `FRONTEND_URL`
 * origin gets credentialed CORS on every route, as before. A `MARKETING_URL`
 * origin gets uncredentialed CORS for `GET`/`OPTIONS` on
 * `MARKETING_CORS_PATHS` only. Anything else gets no CORS headers.
 * Origins are read per call so tests (and a restart with new env) apply.
 */
export function corsOptionsFor(req: CorsRequestLike): CorsOptions {
  const origin = Array.isArray(req.headers.origin)
    ? req.headers.origin[0]
    : req.headers.origin;
  if (!origin) return { origin: false };
  if (frontendOrigins().includes(origin)) {
    return { origin, credentials: true, exposedHeaders: WEB_EXPOSED_HEADERS };
  }
  // Native app shells (TAURI-03): uncredentialed, device-signed requests
  // only, so the origin can never carry a cookie session.
  if (nativeAppOrigins().includes(origin)) {
    return isDeviceRequest(req)
      ? {
          origin,
          credentials: false,
          allowedHeaders: DEVICE_ALLOWED_HEADERS,
          exposedHeaders: DEVICE_EXPOSED_HEADERS,
          maxAge: 600,
        }
      : { origin: false };
  }
  if (!marketingOrigins().includes(origin)) return { origin: false };

  const method = (req.method ?? 'GET').toUpperCase();
  const path = (req.originalUrl ?? req.url ?? '')
    .split('?')[0]
    .replace(/\/$/, '');
  if (
    MARKETING_CORS_METHODS.includes(method) &&
    MARKETING_CORS_PATHS.includes(path)
  ) {
    return { origin, credentials: false, methods: MARKETING_CORS_METHODS };
  }
  return { origin: false };
}

/** `corsOptionsFor` in the callback shape `app.enableCors` takes. */
export function corsOptionsDelegate(
  req: CorsRequestLike,
  callback: (err: Error | null, options: CorsOptions) => void,
): void {
  callback(null, corsOptionsFor(req));
}

/** Socket.IO's extra web origin: `vite preview` of the old frontend. */
const SOCKET_EXTRA_WEB_ORIGINS = ['http://localhost:4173'];

/**
 * Socket.IO (polling transport) CORS per handshake. Web origins:
 * credentialed, as before. Native app origins (`NATIVE_APP_ORIGINS`):
 * uncredentialed, so no cookie rides along; such a socket authenticates only
 * by `auth.token` plus the device signature (socket-session.util.ts).
 */
export function socketCorsOptionsFor(req: {
  headers: { origin?: string | string[] };
}): CorsOptions {
  const raw = req.headers.origin;
  const origin = Array.isArray(raw) ? raw[0] : raw;
  if (!origin) return { origin: false };
  if ([...frontendOrigins(), ...SOCKET_EXTRA_WEB_ORIGINS].includes(origin)) {
    return { origin, credentials: true };
  }
  if (nativeAppOrigins().includes(origin)) {
    return { origin, credentials: false };
  }
  return { origin: false };
}

/** `socketCorsOptionsFor` in the delegate shape the `cors` package takes. */
export function socketCorsDelegate(
  req: { headers: { origin?: string | string[] } },
  callback: (err: Error | null, options: CorsOptions) => void,
): void {
  callback(null, socketCorsOptionsFor(req));
}
