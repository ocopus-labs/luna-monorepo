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

/**
 * Express's compiled `trust proxy` predicate (`app.get('trust proxy fn')`):
 * whether the address at hop `i` (0 = the socket peer) is a trusted proxy.
 */
export type TrustProxyFn = (addr: string, i: number) => boolean;

const TRUST_NOTHING: TrustProxyFn = () => false;

let socketTrustProxy: TrustProxyFn = TRUST_NOTHING;

/**
 * Hand the HTTP app's `trust proxy` predicate to the socket path.
 *
 * A Socket.IO handshake is a raw Node request that engine.io answers before
 * Express sees it, so it has no `req.ip`. `main.ts` registers Express's own
 * compiled predicate here, right after setting `trust proxy`, so a socket's
 * client IP is resolved by exactly the same TRUST_PROXY rules as an HTTP
 * request. Until then (and in tests) nothing is trusted: the socket peer
 * address is used and `X-Forwarded-For` is ignored.
 */
export function setSocketTrustProxy(fn: TrustProxyFn | undefined): void {
  socketTrustProxy = fn ?? TRUST_NOTHING;
}

/**
 * `proxy-addr`'s algorithm (what Express's `req.ip` runs): walk from the
 * socket peer back through `X-Forwarded-For`, right to left, and stop at the
 * first address that is not a trusted proxy.
 */
function proxiedAddress(
  remoteAddress: string | undefined,
  forwardedFor: string | undefined,
  trust: TrustProxyFn,
): string | undefined {
  if (!remoteAddress) return undefined;
  const forwarded = (forwardedFor ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .reverse();
  const addrs = [remoteAddress, ...forwarded];
  for (let i = 0; i < addrs.length - 1; i++) {
    if (!trust(addrs[i], i)) return addrs[i];
  }
  return addrs[addrs.length - 1];
}

/** The parts of a Socket.IO `socket.handshake` the resolver reads. */
export interface SocketHandshakeLike {
  address?: string;
  headers?: Record<string, string | string[] | undefined>;
}

/**
 * {@link resolveClientIp} for a Socket.IO handshake: the same
 * CF-Connecting-IP, trust-proxy and loopback rules as HTTP, with `req.ip`
 * computed from the handshake's peer address and `X-Forwarded-For` under the
 * predicate registered by {@link setSocketTrustProxy}.
 */
export function resolveSocketClientIp(
  handshake: SocketHandshakeLike | undefined,
): string | null {
  if (!handshake) return null;
  const headers = handshake.headers ?? {};
  const ip = proxiedAddress(
    handshake.address,
    firstHeader(headers['x-forwarded-for']),
    socketTrustProxy,
  );
  return resolveClientIp({
    ip,
    headers,
    socket: { remoteAddress: handshake.address },
  });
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
