import { Logger } from '@nestjs/common';

/**
 * Resolving the real client IP behind the Cloudflare tunnel.
 *
 * cloudflared connects to the app from loopback, so `req.socket.remoteAddress`
 * is 127.0.0.1 for every external request. Anything keyed on that address —
 * rate limiters, audit logs — collapses into a single shared bucket.
 *
 * Order of preference:
 *  1. `CF-Connecting-IP` — set by Cloudflare on every proxied request and
 *     overwritten at the edge, so a client cannot forge it.
 *  2. `req.ip` — correct only when Express `trust proxy` is configured, which
 *     makes it the left-most untrusted entry of `X-Forwarded-For`.
 *  3. The raw socket address.
 *
 * `X-Forwarded-For` is never read directly: without a trust-proxy boundary it
 * is attacker-controlled, and spoofing it would defeat any IP-scoped limit.
 */

const logger = new Logger('ClientIp');

let loopbackWarningIssued = false;

export interface IpBearingRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

/** Strips the IPv6-mapped IPv4 prefix so ::ffff:1.2.3.4 and 1.2.3.4 share a key. */
function normalize(ip: string): string {
  const trimmed = ip.trim();
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

function isLoopback(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');
}

/**
 * The client IP, or `null` when only a loopback address could be determined.
 *
 * Returning `null` rather than the loopback address is deliberate. A caller
 * that keys a rate limit on it would otherwise put every customer behind the
 * tunnel into one bucket — a misconfigured `trust proxy` would turn a 5/hour
 * per-IP limit into 5/hour for the entire platform. Callers are expected to
 * skip IP-scoped limiting when this returns `null` and rely on their other
 * dimensions (e.g. per-phone limits), trading a weaker limit for staying up.
 */
export function resolveClientIp(req: IpBearingRequest): string | null {
  const cfIp = firstHeader(req.headers?.['cf-connecting-ip']);
  if (cfIp) return normalize(cfIp);

  const candidate = req.ip || req.socket?.remoteAddress;
  if (!candidate) return null;

  const ip = normalize(candidate);
  if (isLoopback(ip)) {
    if (!loopbackWarningIssued) {
      loopbackWarningIssued = true;
      logger.warn(
        'Client IP resolved to loopback: no CF-Connecting-IP header and no ' +
          'trust-proxy boundary. IP-scoped rate limits will be skipped. Set ' +
          'TRUST_PROXY if this app sits behind a reverse proxy.',
      );
    }
    return null;
  }

  return ip;
}

/** Test seam — the loopback warning is emitted once per process. */
export function resetLoopbackWarningForTests(): void {
  loopbackWarningIssued = false;
}
