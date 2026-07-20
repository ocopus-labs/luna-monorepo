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
  const raw = process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL;
  const origins = raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);

  return origins.length > 0 ? origins : [DEFAULT_FRONTEND_URL];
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
