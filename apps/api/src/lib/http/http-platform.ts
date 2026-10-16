import proxyAddr from 'proxy-addr';
import type { TrustProxyFn } from '../common/utils/client-ip.util';

/**
 * The HTTP platform the API runs on (`HTTP_PLATFORM`): `express` (default) or
 * `fastify`. Both serve the same routes, status codes, headers and bodies;
 * `fastify` exists so the two can be benchmarked side by side and rolled back
 * with one env change (docs/benchmarks/2026-10-16-fastify-trial.md).
 */
export type HttpPlatform = 'express' | 'fastify';

export function resolveHttpPlatform(
  raw: string | undefined = process.env.HTTP_PLATFORM,
): HttpPlatform {
  const value = raw?.trim().toLowerCase();
  if (!value || value === 'express') return 'express';
  if (value === 'fastify') return 'fastify';
  throw new Error(
    `HTTP_PLATFORM must be "express" or "fastify" (got "${raw}").`,
  );
}

/** A `trust proxy` value as Express (and Fastify's `trustProxy`) accept it. */
export type TrustProxySetting = boolean | number | string;

/**
 * Parses TRUST_PROXY into the value Express's `trust proxy` setting expects:
 * a hop count ("1"), a list of addresses/CIDRs, or a preset ("loopback",
 * "uniquelocal"); "true"/"false" are booleans. Default in production is 1
 * (exactly one reverse proxy), elsewhere "loopback" (INF-05). Fastify's
 * `trustProxy` takes the same values with the same meaning.
 */
export function resolveTrustProxy(
  raw: string | undefined = process.env.TRUST_PROXY,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): TrustProxySetting {
  const value = raw?.trim();
  if (!value) return nodeEnv === 'production' ? 1 : 'loopback';
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

/**
 * The compiled predicate for a `trust proxy` value, built exactly as Express
 * builds `app.get('trust proxy fn')` (express/lib/utils `compileTrust`), and
 * as Fastify builds its own for `request.ip`. Used for socket handshakes and
 * raw requests, which get no `req.ip` from the framework.
 */
export function compileTrustProxy(value: TrustProxySetting): TrustProxyFn {
  if (value === true) return () => true;
  if (value === false) return () => false;
  if (typeof value === 'number') return (_addr, i) => i < value;
  return proxyAddr.compile(
    value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  );
}
