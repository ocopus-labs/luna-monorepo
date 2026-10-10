import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import { frontendOrigins, marketingOrigins } from './frontend-url.util';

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
  headers: { origin?: string | string[] };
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
    return { origin, credentials: true };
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
