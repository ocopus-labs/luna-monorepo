import { Logger } from '@nestjs/common';

/**
 * Resolving the real client IP behind the Cloudflare tunnel.
 *
 * cloudflared connects to the app from loopback, so `req.socket.remoteAddress`
 * is 127.0.0.1 for every external request. Anything keyed on that address —
 * rate limiters, audit logs — collapses into a single shared bucket.
 *
 * Order of preference:
 *  1. `CF-Connecting-IP`, only when `TRUST_CF_CONNECTING_IP=true`. Cloudflare
 *     overwrites it at the edge, but that only makes it trustworthy if the
 *     origin refuses non-Cloudflare traffic; otherwise any client can send it.
 *  2. `req.ip` — correct only when Express `trust proxy` is configured, which
 *     makes it the left-most untrusted entry of `X-Forwarded-For`.
 *  3. The raw socket address.
 *
 * Opt-in rather than opt-out: a wrong "true" lets clients pick their own
 * rate-limit identity, while a wrong "false" just falls back to `req.ip`.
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
  const cfIp =
    process.env.TRUST_CF_CONNECTING_IP !== 'true'
      ? undefined
      : firstHeader(req.headers?.['cf-connecting-ip']);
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

/**
 * Header carrying the server-resolved client IP to Better Auth, whose rate
 * limiter only reads request headers (it never sees Express's `req.ip`).
 */
export const CLIENT_IP_HEADER = 'x-resolved-client-ip';

/**
 * Express middleware: overwrite {@link CLIENT_IP_HEADER} with
 * `resolveClientIp(req)` (or remove it when unresolvable), so a client can
 * never supply its own value. Both Better Auth configs read only this header
 * (`advanced.ipAddress.ipAddressHeaders`), which aligns their rate limiter and
 * session IPs with the trust-proxy boundary instead of trusting a raw,
 * spoofable `X-Forwarded-For`.
 */
export function clientIpHeaderMiddleware(
  req: IpBearingRequest & {
    headers: Record<string, string | string[] | undefined>;
  },
  _res: unknown,
  next: () => void,
): void {
  const ip = resolveClientIp(req);
  if (ip) {
    req.headers[CLIENT_IP_HEADER] = ip;
  } else {
    delete req.headers[CLIENT_IP_HEADER];
  }
  next();
}
