import type { ExecutionContext } from '@nestjs/common';
import { QR_DEVICE_COOKIE, QR_DEVICE_HEADER } from 'src/lib/qr-abuse/qr-abuse';
import { resolveClientIp, type IpBearingRequest } from './client-ip.util';

/**
 * Throttles for the guest routes (QA P0-2, 2026-10-20; QA-7, 2026-10-23).
 *
 * Every guest at a restaurant usually shares the restaurant's Wi-Fi address,
 * and mobile guests share a carrier NAT address with many strangers, so a
 * tight per-IP limit throttles diners against each other: QA P0-2 found a
 * second guest at a table refused, and QA-7 found 8 devices on one address
 * getting 35 refusals out of 40 delivery checks (30 a minute per IP across
 * every business). Guests are now limited by who they are, and the IP keeps
 * only ceilings: one per store (so one busy business on a carrier NAT never
 * eats another's budget) and a higher one across every store against floods.
 *
 * Each route has three tiers (`short`, `medium`, `long`). `@nestjs/throttler`
 * keys every bucket by route handler too, so "per IP" means per IP per route.
 *
 * | Route | short: per guest device | medium: per IP + store | long: per IP |
 * |---|---|---|---|
 * | Guest reads (menu, home, item, config, booking config + slots, public reviews, privacy, push config) | 5 / 2 s | 600 / min | 1,800 / min |
 * | Delivery check (address sheet) | 5 / 2 s | 600 / min | 1,800 / min |
 * | QR + online quote | 6 / 2 s | 600 / min | 1,800 / min |
 * | Table calls list (polled every 5 s) | 10 / 2 s | 600 / min | 1,800 / min |
 * | QR place, online checkout, booking create (unchanged) | 3 / 10 s | 60 / min per IP | 400 / h per IP |
 *
 * | Tracker (token) route | short: per IP + token | medium: per IP | long: per IP |
 * |---|---|---|---|
 * | Order / delivery / booking / waitlist tracker, tracker review sheets | 3 / 2 s | 300 / 10 s | 1,200 / min |
 * | Rider link (reads + moves) | 10 / 2 s | 200 / 10 s | 600 / min |
 * | Rider location ping | 1 / 10 s | 200 / 10 s | 600 / min |
 *
 * The guest device is the `qr_did` cookie, else the web app's `x-device-id`
 * (its localStorage id). A request with neither (a server-rendered first
 * paint, which reaches the API from the web server with the guest's
 * forwarded address but no device, or a script) shares one bucket per IP and
 * store with every other device-less caller there, so it gets
 * {@link ANONYMOUS_BURST_FACTOR} times the burst.
 *
 * A device id is the client's to choose, which is why the IP ceilings stay:
 * a bot minting ids still stops at 600 a minute per store and 1,800 a minute
 * per route from one address. The write routes keep their strict limits,
 * and behind those the QR place service keeps the caps that know the table
 * and the guest (BE-OO-27, unchanged): 2 orders waiting per table, 6 an hour
 * per device, 3 in 10 minutes and 6 an hour per phone (429
 * `QR_PHONE_LIMIT`), plus the spam blocklist and table auto-pause (BE-OO-29).
 */
export const GUEST_THROTTLE = {
  /** Per guest device, for the routes that create an order. */
  placeBurst: { ttl: 10_000, limit: 3 },
  /** Per IP, for the routes that create an order. */
  placePerMinute: { ttl: 60_000, limit: 60 },
  /** Per guest device, for pricing a cart (debounced by the client). */
  quoteBurst: { ttl: 2_000, limit: 6 },
  /** Per guest device, for the menu, the store's info and delivery checks. */
  readBurst: { ttl: 2_000, limit: 5 },
  /** Per guest device, for the table's call list (polled every 5 s). */
  pollBurst: { ttl: 2_000, limit: 10 },
  /** Per IP + store: every guest of one business behind one address. */
  readPerStore: { ttl: 60_000, limit: 600 },
  /** Per IP, every store: the flood ceiling of a guest read route. */
  readPerIp: { ttl: 60_000, limit: 1_800 },
  /** Per IP + tracking token: one guest's tracker polls. */
  trackBurst: { ttl: 2_000, limit: 3 },
  /** Per IP, every tracker on the network, over 10 s. */
  trackPerIpBurst: { ttl: 10_000, limit: 300 },
  /** Per IP, every tracker on the network, over a minute. */
  trackPerMinute: { ttl: 60_000, limit: 1_200 },
  /** Per IP, every rider link on the network, over 10 s. */
  riderPerIpBurst: { ttl: 10_000, limit: 200 },
  /** Per IP, every rider link on the network, over a minute. */
  riderPerMinute: { ttl: 60_000, limit: 600 },
} as const;

/**
 * How many times the per-device burst a device-less request gets: those
 * requests share one bucket per IP and store (see {@link GUEST_THROTTLE}).
 */
export const ANONYMOUS_BURST_FACTOR = 4;

/** The guest order routes' hourly ceiling per IP (QR place, online checkout). */
export const QR_PLACE_HOURLY_LIMIT_DEFAULT = 400;

/**
 * Hourly per-IP ceiling for `POST /public/order/:slug/place` and
 * `POST /order-online/:slug/checkout`. `QR_PLACE_HOURLY_LIMIT` raises it for
 * local e2e runs only: it is ignored when `NODE_ENV` is `production`, and
 * anything that isn't a positive integer above the default falls back to it.
 * Read once, when the controllers' decorators are evaluated.
 *
 * @manifestValue 400
 */
export function qrPlaceHourlyLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  if (env.NODE_ENV === 'production') return QR_PLACE_HOURLY_LIMIT_DEFAULT;
  const raw = env.QR_PLACE_HOURLY_LIMIT;
  const n = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n > QR_PLACE_HOURLY_LIMIT_DEFAULT
    ? n
    : QR_PLACE_HOURLY_LIMIT_DEFAULT;
}

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** The guest device a request names (cookie first), or null. Never minted here. */
export function guestDeviceId(req: {
  cookies?: unknown;
  headers?: Record<string, string | string[] | undefined>;
}): string | null {
  const cookie = (req.cookies as Record<string, unknown> | undefined)?.[
    QR_DEVICE_COOKIE
  ];
  const raw = req.headers?.[QR_DEVICE_HEADER];
  for (const v of [cookie, Array.isArray(raw) ? raw[0] : raw]) {
    if (typeof v === 'string' && DEVICE_ID_RE.test(v)) return v;
  }
  return null;
}

/** The caller's IP, the same address the global throttler and audit logs use. */
function guestIp(req: Record<string, any>): string {
  return (
    resolveClientIp(req as IpBearingRequest) ??
    (req.ip as string | undefined) ??
    (req.socket as { remoteAddress?: string } | undefined)?.remoteAddress ??
    'unresolved'
  );
}

/**
 * A route param folded to lower case, bounded and percent-encoded (so a `|`
 * in a slug can't forge another key's `|guest:` part), or `-` when absent.
 */
function guestParam(req: Record<string, any>, param: string): string {
  const raw = (req.params as Record<string, unknown> | undefined)?.[param];
  return typeof raw === 'string'
    ? encodeURIComponent(raw.toLowerCase().slice(0, 120))
    : '-';
}

/**
 * A route-level `getTracker` for the guest routes: one bucket per guest
 * device at one store, `<ip>|<param>:<value>|guest:<device>`, so diners on
 * one Wi-Fi don't share a budget. Without a device id (a first request with
 * no cookie, a server-rendered page, or a script) it falls back to
 * `<ip>|<param>:<value>`. The IP is kept in the key so a device id copied to
 * another network starts afresh rather than spending someone else's budget.
 * Pair it with per-IP tiers.
 *
 * @manifestValue "ip+route-param+guest-device"
 */
export function guestDeviceTracker(param: string) {
  return (req: Record<string, any>): Promise<string> => {
    const base = `${guestIp(req)}|${param}:${guestParam(req, param)}`;
    const device = guestDeviceId(req);
    return Promise.resolve(device ? `${base}|guest:${device}` : base);
  };
}

/**
 * A route-level `getTracker` for the per-store IP ceiling (QA-7):
 * `<ip>|<param>:<value>`, every guest of one store (or one tracking token)
 * behind one address. Case-folded and bounded, so a caller can't mint
 * buckets by changing case.
 *
 * @manifestValue "ip+route-param"
 */
export function guestStoreTracker(param: string) {
  return (req: Record<string, any>): Promise<string> =>
    Promise.resolve(`${guestIp(req)}|${param}:${guestParam(req, param)}`);
}

/**
 * A guest burst limit (QA-7): `limit` for a request that names its device,
 * {@link ANONYMOUS_BURST_FACTOR} times it for one that doesn't (those share
 * one bucket per IP and store). The capability manifest records `limit`.
 *
 * @manifestArg 0
 */
export function guestBurstLimit(limit: number) {
  return (context: ExecutionContext): number =>
    guestDeviceId(context.switchToHttp().getRequest<Record<string, any>>())
      ? limit
      : limit * ANONYMOUS_BURST_FACTOR;
}

/*
 * The decorator arguments below are plain object literals (not built by a
 * helper) so the capability manifest generator can read them.
 */

/** Per IP + store: every guest of one business behind one address. */
const STORE_CEILING = {
  ttl: GUEST_THROTTLE.readPerStore.ttl,
  limit: GUEST_THROTTLE.readPerStore.limit,
  getTracker: guestStoreTracker('slug'),
};

/** Per IP across every store; no tracker = the global one, the IP alone. */
const IP_CEILING = {
  ttl: GUEST_THROTTLE.readPerIp.ttl,
  limit: GUEST_THROTTLE.readPerIp.limit,
};

/**
 * A guest read on `:slug` (QA-7, see {@link GUEST_THROTTLE}): per guest
 * device 5 / 2 s, per IP + store, per IP. Menu, home, item, config, booking
 * config + slots, public reviews, privacy notice, delivery check.
 */
export const GUEST_READ_THROTTLE = {
  short: {
    ttl: GUEST_THROTTLE.readBurst.ttl,
    limit: guestBurstLimit(GUEST_THROTTLE.readBurst.limit),
    getTracker: guestDeviceTracker('slug'),
  },
  medium: STORE_CEILING,
  long: IP_CEILING,
};

/** Pricing a cart on `:slug` (QA-7): 6 / 2 s per device, the read ceilings. */
export const GUEST_QUOTE_THROTTLE = {
  short: {
    ttl: GUEST_THROTTLE.quoteBurst.ttl,
    limit: guestBurstLimit(GUEST_THROTTLE.quoteBurst.limit),
    getTracker: guestDeviceTracker('slug'),
  },
  medium: STORE_CEILING,
  long: IP_CEILING,
};

/** A guest poll on `:slug` (table calls, QA-7): 10 / 2 s per device, the read ceilings. */
export const GUEST_POLL_THROTTLE = {
  short: {
    ttl: GUEST_THROTTLE.pollBurst.ttl,
    limit: guestBurstLimit(GUEST_THROTTLE.pollBurst.limit),
    getTracker: guestDeviceTracker('slug'),
  },
  medium: STORE_CEILING,
  long: IP_CEILING,
};

/** Per IP, every tracker on the network (QA-7). */
const TRACKER_IP_BURST = {
  ttl: GUEST_THROTTLE.trackPerIpBurst.ttl,
  limit: GUEST_THROTTLE.trackPerIpBurst.limit,
};
const TRACKER_IP_MINUTE = {
  ttl: GUEST_THROTTLE.trackPerMinute.ttl,
  limit: GUEST_THROTTLE.trackPerMinute.limit,
};

/**
 * A tracker poll on `:token` (delivery, booking, waitlist; QA-7): per IP +
 * token 3 / 2 s, then per IP over 10 s and a minute. The token is
 * unguessable and one guest's, so it needs no device.
 */
export const TOKEN_TRACKER_THROTTLE = {
  short: {
    ttl: GUEST_THROTTLE.trackBurst.ttl,
    limit: GUEST_THROTTLE.trackBurst.limit,
    getTracker: guestStoreTracker('token'),
  },
  medium: TRACKER_IP_BURST,
  long: TRACKER_IP_MINUTE,
};

/** {@link TOKEN_TRACKER_THROTTLE} for the order tracker's `:trackingToken`. */
export const ORDER_TRACKER_THROTTLE = {
  short: {
    ttl: GUEST_THROTTLE.trackBurst.ttl,
    limit: GUEST_THROTTLE.trackBurst.limit,
    getTracker: guestStoreTracker('trackingToken'),
  },
  medium: TRACKER_IP_BURST,
  long: TRACKER_IP_MINUTE,
};

/**
 * The per-IP ceilings of the rider link (QA-7): every rider on one carrier
 * NAT shares them; each link keeps its own per-token `short` tier.
 */
export const RIDER_IP_CEILINGS = {
  medium: {
    ttl: GUEST_THROTTLE.riderPerIpBurst.ttl,
    limit: GUEST_THROTTLE.riderPerIpBurst.limit,
  },
  long: {
    ttl: GUEST_THROTTLE.riderPerMinute.ttl,
    limit: GUEST_THROTTLE.riderPerMinute.limit,
  },
};
