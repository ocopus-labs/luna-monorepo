import { createHash, createHmac, randomInt, randomUUID } from 'crypto';
import {
  deriveSubkey,
  isEncryptionEnabled,
} from 'src/lib/crypto/field-encryption';

/**
 * QR anti-abuse (BE-OO-25..30). Threat model: a photographed or shared table
 * QR is not a secret and a location can be faked, so the API gates QR orders
 * on a seated table, caps them, and gives staff hints. It never blocks on
 * location.
 */

// ── Device id ─────────────────────────────────────────────────────────────

/** First-party cookie holding the QR device id (httpOnly, Lax, 1 year). */
export const QR_DEVICE_COOKIE = 'qr_did';
/** Request header the web app sends with its localStorage device uuid. */
export const QR_DEVICE_HEADER = 'x-device-id';
export const QR_DEVICE_COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** The device a QR request came from. */
export interface QrDevice {
  id: string;
  /** No cookie or header came with the request: the id was minted now. */
  minted: boolean;
}

/**
 * The cookie wins over the header when both are sent (the cookie can't be
 * read or rewritten by page script). A malformed value is ignored. With
 * neither, a fresh id is minted for the response cookie.
 */
export function resolveQrDevice(cookie: unknown, header: unknown): QrDevice {
  for (const v of [cookie, Array.isArray(header) ? header[0] : header]) {
    if (typeof v === 'string' && DEVICE_ID_RE.test(v)) {
      return { id: v, minted: false };
    }
  }
  return { id: randomUUID(), minted: true };
}

// ── Hashing ───────────────────────────────────────────────────────────────

function abuseKey(): Buffer | string {
  if (isEncryptionEnabled()) return deriveSubkey('qr-abuse-v1');
  const secret = process.env.BETTER_AUTH_SECRET;
  if (secret && secret.length >= 16) return secret;
  // Dev without secrets: still a one-way hash, just not keyed.
  return createHash('sha256').update('qr-abuse-dev').digest();
}

/**
 * HMAC of a device id or a phone for the QR abuse records (orders, blocks).
 * Purpose-bound key (HKDF of FIELD_ENCRYPTION_KEY, else the auth secret), so
 * it can't be joined to the Customer blind index, and the raw value is never
 * stored. Phones are hashed in canonical form (`normalizePhone` first).
 * Changing FIELD_ENCRYPTION_KEY (or moving an environment from the auth
 * secret to it) changes every hash: existing blocks and device history stop
 * matching. Blocks are 30-day, so that is a reset, not a leak.
 */
export function qrAbuseHash(kind: 'device' | 'phone', value: string): string {
  return createHmac('sha256', abuseKey())
    .update(`${kind}:${value.trim()}`)
    .digest('hex');
}

// ── Limits ────────────────────────────────────────────────────────────────

export const QR_PIN_MAX_ATTEMPTS = 5;
export const QR_PIN_WINDOW_MS = 10 * 60 * 1000;
/**
 * Wrong PINs per table session from all devices together. The device id is
 * the client's to choose, so the per-device limit alone can be reset by
 * sending a new one; this one can't.
 */
export const QR_PIN_MAX_TABLE_ATTEMPTS = 15;
export const QR_PIN_TABLE_WINDOW_MS = 12 * 60 * 60 * 1000;
export const QR_PENDING_PER_TABLE = 2;
export const QR_DEVICE_HOURLY_DEFAULT = 6;
export const QR_PHONE_HOURLY_DEFAULT = 6;
export const QR_HOUR_MS = 60 * 60 * 1000;
export const QR_BLOCK_DAYS = 30;
export const QR_SPAM_PAUSE_COUNT = 3;
export const QR_SPAM_PAUSE_WINDOW_MS = 60 * 60 * 1000;
export const QR_REJECTED_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
export const QR_FAR_FROM_STORE_KM = 1;

/**
 * Hourly caps per device and per phone. Like `qrPlaceHourlyLimit`, the
 * `QR_PLACE_HOURLY_LIMIT` override raises them outside production only (for
 * local e2e); production always uses the defaults.
 */
export function qrHourlyCaps(
  env: Record<string, string | undefined> = process.env,
): {
  device: number;
  phone: number;
} {
  const base = {
    device: QR_DEVICE_HOURLY_DEFAULT,
    phone: QR_PHONE_HOURLY_DEFAULT,
  };
  if (env.NODE_ENV === 'production') return base;
  const raw = env.QR_PLACE_HOURLY_LIMIT;
  const n = raw === undefined || raw === '' ? NaN : Number(raw);
  if (!Number.isInteger(n) || n <= 0) return base;
  return { device: Math.max(n, base.device), phone: Math.max(n, base.phone) };
}

// ── Table PIN ─────────────────────────────────────────────────────────────

/** A fresh 4-digit table PIN ("0000"–"9999"). */
export function generateTablePin(): string {
  return String(randomInt(0, 10_000)).padStart(4, '0');
}

/** Session key for a table session: its start time (or a constant). */
export function tableSessionKey(session: unknown): string {
  const s = session as { startedAt?: unknown } | null;
  return typeof s?.startedAt === 'string' ? s.startedAt : 'open';
}

// ── Distance ──────────────────────────────────────────────────────────────

export interface LatLng {
  lat: number;
  lng: number;
}

/** Great-circle distance in km (haversine). */
export function distanceKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The business's own pin (`address.coordinates`), when it has one. */
export function businessCoordinates(address: unknown): LatLng | null {
  const c = (
    address as { coordinates?: { lat?: unknown; lng?: unknown } } | null
  )?.coordinates;
  const lat = Number(c?.lat);
  const lng = Number(c?.lng);
  if (!c || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat, lng };
}

// ── Risk flags ────────────────────────────────────────────────────────────

/** BE-OO-28: hints for staff on a QR order. They never block. */
export const QR_RISK_FLAGS = [
  'firstOrderOnTable',
  'newDevice',
  'farFromStore',
  'repeatRejectedDevice',
  'tableNotSeated',
] as const;
export type QrRiskFlag = (typeof QR_RISK_FLAGS)[number];

/** The reject reason that marks a QR order as spam (BE-OO-29). */
export function isSpamReason(reason: string | undefined | null): boolean {
  return typeof reason === 'string' && reason.trim().toLowerCase() === 'spam';
}
