import { QR_DEVICE_COOKIE, QR_DEVICE_HEADER } from 'src/lib/qr-abuse/qr-abuse';
import { resolveClientIp, type IpBearingRequest } from './client-ip.util';

/**
 * Throttles for the guest ordering routes (QA P0-2, 2026-10-20).
 *
 * Every guest at a restaurant usually shares the restaurant's Wi-Fi address,
 * and mobile guests often share a carrier NAT address, so a tight per-IP
 * limit throttles diners against each other (the audit: a second guest at
 * the table got "Too many requests", and a restaurant was capped at 20 QR
 * orders an hour). Orders are now limited by who is ordering, and the IP
 * keeps only a ceiling against floods:
 *
 * | Route | Per guest device (`qr_did` cookie, else `x-device-id`) | Per IP ceiling |
 * |---|---|---|
 * | QR place | 3 / 10 s | 60 / min, 400 / h |
 * | Online checkout | 3 / 10 s | 60 / min, 400 / h |
 * | QR + online quote | 6 / 2 s | 300 / min |
 * | QR info + menu, online menu + config | 5 / 2 s | 300 / min |
 * | Order tracker (read) | 3 / 2 s per IP + tracking token | 600 / min |
 *
 * Behind those, the QR place service keeps the order caps that know the
 * table and the guest (BE-OO-27, unchanged): 2 orders waiting per table, 6
 * an hour per device, 3 in 10 minutes and 6 an hour per phone (429
 * `QR_PHONE_LIMIT`), plus the spam blocklist and table auto-pause (BE-OO-29).
 * A device id is the client's to choose, which is why the IP ceilings stay:
 * a bot minting ids still stops at 60 a minute from one address. Sized for
 * a busy restaurant on one address: 400 orders an hour is about one every
 * 9 seconds, all hour.
 */
export const GUEST_THROTTLE = {
  /** Per guest device, for the routes that create an order. */
  placeBurst: { ttl: 10_000, limit: 3 },
  /** Per IP, for the routes that create an order. */
  placePerMinute: { ttl: 60_000, limit: 60 },
  /** Per guest device, for pricing a cart (debounced by the client). */
  quoteBurst: { ttl: 2_000, limit: 6 },
  /** Per guest device, for the menu and the store's info. */
  readBurst: { ttl: 2_000, limit: 5 },
  /** Per IP, for the reads and quotes. */
  readPerMinute: { ttl: 60_000, limit: 300 },
  /** Per IP + tracking token: one guest's tracker polls. */
  trackBurst: { ttl: 2_000, limit: 3 },
  /** Per IP, every tracker on the network. */
  trackPerMinute: { ttl: 60_000, limit: 600 },
} as const;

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

/**
 * A route-level `getTracker` for the guest routes: one bucket per guest
 * device at one store, `<ip>|<param>:<value>|guest:<device>`, so diners on
 * one Wi-Fi don't share a budget. Without a device id (a first request with
 * no cookie, or a script) it falls back to `<ip>|<param>:<value>`. The IP is
 * kept in the key so a device id copied to another network starts afresh
 * rather than spending someone else's budget. Pair it with per-IP tiers.
 *
 * @manifestValue "ip+route-param+guest-device"
 */
export function guestDeviceTracker(param: string) {
  return (req: Record<string, any>): Promise<string> => {
    const ip =
      resolveClientIp(req as IpBearingRequest) ??
      (req.ip as string | undefined) ??
      (req.socket as { remoteAddress?: string } | undefined)?.remoteAddress ??
      'unresolved';
    const rawParam = (req.params as Record<string, unknown> | undefined)?.[
      param
    ];
    const value =
      typeof rawParam === 'string'
        ? rawParam.toLowerCase().slice(0, 120)
        : '-';
    const device = guestDeviceId(req);
    return Promise.resolve(
      device
        ? `${ip}|${param}:${value}|guest:${device}`
        : `${ip}|${param}:${value}`,
    );
  };
}
