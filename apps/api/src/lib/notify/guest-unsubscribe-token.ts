import { createHmac, hkdfSync, timingSafeEqual } from 'crypto';
import { GUEST_NOTIFY_TYPES, type GuestNotifyType } from '@ocopus/domain';

/**
 * One-click "stop these emails" links for guest accounts (CX10, plan §10:
 * review replies are not transactional, so they carry an unsubscribe):
 *
 *   g1.<base64url(endCustomerId.type)>.<base64url(HMAC-SHA256)>
 *
 * Stateless, like the campaign tokens (`lib/customers/unsubscribe-token.ts`)
 * but under its own key and version, so neither kind can stand in for the
 * other. The token names no contact detail. Using it turns that type's
 * email switch off; it never deletes anything.
 *
 * Key: an HKDF subkey (`guest-unsubscribe-v1`) of `UNSUBSCRIBE_TOKEN_KEY`,
 * else of `BLIND_INDEX_KEY`; a fixed dev key outside production only.
 */

const VERSION = 'g1';
const DEV_FALLBACK = 'ocopus-dev-guest-unsubscribe-key-not-for-production';
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

function keyMaterial(): Buffer {
  const base =
    [process.env.UNSUBSCRIBE_TOKEN_KEY, process.env.BLIND_INDEX_KEY].find(
      (k) => typeof k === 'string' && k.length >= 16,
    ) ?? null;
  if (base) {
    return Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(base, 'utf8'),
        Buffer.alloc(0),
        'guest-unsubscribe-v1',
        32,
      ),
    );
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'UNSUBSCRIBE_TOKEN_KEY (or BLIND_INDEX_KEY) must be set in production',
    );
  }
  return Buffer.from(DEV_FALLBACK, 'utf8');
}

function sign(body: string): string {
  return createHmac('sha256', keyMaterial())
    .update(`${VERSION}.${body}`)
    .digest('base64url');
}

export interface GuestUnsubscribePayload {
  endCustomerId: string;
  type: GuestNotifyType;
}

export function signGuestUnsubscribeToken(p: GuestUnsubscribePayload): string {
  const body = Buffer.from(`${p.endCustomerId}.${p.type}`, 'utf8').toString(
    'base64url',
  );
  return `${VERSION}.${body}.${sign(body)}`;
}

/** The payload, or null when malformed, of another version, or tampered. */
export function verifyGuestUnsubscribeToken(
  token: unknown,
): GuestUnsubscribePayload | null {
  if (typeof token !== 'string' || token.length > 300) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== VERSION) return null;
  const [, body, mac] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(mac)) {
    return null;
  }
  const expected = Buffer.from(sign(body), 'utf8');
  const given = Buffer.from(mac, 'utf8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return null;
  }
  const [id, type, ...rest] = Buffer.from(body, 'base64url')
    .toString('utf8')
    .split('.');
  if (rest.length || !ID_RE.test(id ?? '')) return null;
  if (!(GUEST_NOTIFY_TYPES as readonly string[]).includes(type ?? '')) {
    return null;
  }
  return { endCustomerId: id, type: type as GuestNotifyType };
}
