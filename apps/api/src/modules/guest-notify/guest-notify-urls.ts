import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';

/** The public routes a guest email points at (under `/api/v1`). */
export const API_PUBLIC_PATH = {
  /** RFC 8058 one-click: `POST …/<token>` turns review reply emails off. */
  unsubscribe: '/api/v1/public/notifications/unsubscribe',
} as const;

/**
 * An absolute URL on an origin that routes `/api/**` to this API (the
 * campaign one-click rule): `API_PUBLIC_URL`, else `AUTH_BASE_URL`, else the
 * web origin (dev, through the proxy).
 */
export function apiPublicUrl(path: string): string {
  const base = (
    process.env.API_PUBLIC_URL ||
    process.env.AUTH_BASE_URL ||
    primaryFrontendUrl()
  ).replace(/\/$/, '');
  return `${base}${path}`;
}
