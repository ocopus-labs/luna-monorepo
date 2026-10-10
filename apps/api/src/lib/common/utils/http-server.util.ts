import type { Server } from 'http';

/**
 * Default idle keep-alive timeout for the HTTP server, in ms.
 *
 * Node's own default is 5 s. Two problems with that:
 * - Behind a reverse proxy that pools upstream connections (Traefik, which
 *   Coolify runs, keeps idle backend connections for 90 s; AWS ALB 60 s), the
 *   app closes a connection the proxy still considers reusable. A request the
 *   proxy sends on it as it closes fails with a 502. The app's idle timeout
 *   must outlast the proxy's.
 * - Clients with a few seconds between requests (POS tills, KDS polling,
 *   guests reading a menu) reconnect for nearly every request. Under load in
 *   the 2026-10-10 benchmark that left ~11k sockets in TIME_WAIT and connects
 *   that stalled for seconds.
 */
export const DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 95_000;

/** `HTTP_KEEP_ALIVE_TIMEOUT_MS` as a positive integer, else the default. */
export function resolveKeepAliveTimeoutMs(
  raw = process.env.HTTP_KEEP_ALIVE_TIMEOUT_MS,
): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isInteger(n) && n > 0
    ? n
    : DEFAULT_KEEP_ALIVE_TIMEOUT_MS;
}

/**
 * Apply the keep-alive timeout. `headersTimeout` must not be shorter than it,
 * or a reused connection's next request can be cut off while idle.
 */
export function configureKeepAlive(
  server: Pick<Server, 'keepAliveTimeout' | 'headersTimeout'>,
  timeoutMs = resolveKeepAliveTimeoutMs(),
): void {
  server.keepAliveTimeout = timeoutMs;
  if (server.headersTimeout <= timeoutMs) {
    server.headersTimeout = timeoutMs + 1_000;
  }
}
