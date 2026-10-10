import { createHmac, hkdfSync, timingSafeEqual } from 'crypto';

/**
 * Stateless unsubscribe tokens (customers-brief D3, §6.7):
 *
 *   v1.<base64url(restaurantId.customerId.channel.campaignId)>.<base64url(HMAC-SHA256)>
 *
 * No table: the effect of using one is a consent state change plus an
 * append-only `customer_consent_events` row. The token names no contact
 * detail, so a leaked link reveals only opaque ids.
 *
 * Key: `UNSUBSCRIBE_TOKEN_KEY`, or an HKDF subkey of `BLIND_INDEX_KEY` (info
 * `unsubscribe-token-v1`) so a deployment that already has the PII keys
 * needs nothing new. Outside production a fixed dev key is used as a last
 * resort; production refuses to mint or verify without a real key.
 */

export interface UnsubscribePayload {
  restaurantId: string;
  customerId: string;
  channel: string;
  /** Null for a link not tied to one campaign. */
  campaignId: string | null;
}

const VERSION = 'v1';
const DEV_FALLBACK = 'ocopus-dev-unsubscribe-key-not-for-production';
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const CHANNEL_RE = /^[a-z]{2,16}$/;

function keyMaterial(): Buffer {
  const explicit = process.env.UNSUBSCRIBE_TOKEN_KEY;
  if (explicit && explicit.length >= 16) return Buffer.from(explicit, 'utf8');
  const blind = process.env.BLIND_INDEX_KEY;
  if (blind && blind.length >= 16) {
    return Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(blind, 'utf8'),
        Buffer.alloc(0),
        'unsubscribe-token-v1',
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

export function signUnsubscribeToken(p: UnsubscribePayload): string {
  const parts = [p.restaurantId, p.customerId, p.channel, p.campaignId ?? '-'];
  const body = Buffer.from(parts.join('.'), 'utf8').toString('base64url');
  return `${VERSION}.${body}.${sign(body)}`;
}

/** The payload, or null when malformed, of an unknown version, or tampered. */
export function verifyUnsubscribeToken(
  token: string,
): UnsubscribePayload | null {
  if (typeof token !== 'string' || token.length > 512) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== VERSION) return null;
  const [, body, mac] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(mac))
    return null;
  const expected = Buffer.from(sign(body), 'utf8');
  const given = Buffer.from(mac, 'utf8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given))
    return null;
  const fields = Buffer.from(body, 'base64url').toString('utf8').split('.');
  if (fields.length !== 4) return null;
  const [restaurantId, customerId, channel, campaign] = fields;
  if (
    !ID_RE.test(restaurantId) ||
    !ID_RE.test(customerId) ||
    !CHANNEL_RE.test(channel)
  )
    return null;
  if (campaign !== '-' && !ID_RE.test(campaign)) return null;
  return {
    restaurantId,
    customerId,
    channel,
    campaignId: campaign === '-' ? null : campaign,
  };
}

/**
 * HMAC of a client IP for consent events from public sources; never the IP.
 * Its own HKDF subkey (`consent-ip-v1`), separate from token signing. With
 * only the public dev fallback key available it stores nothing: a hash under
 * a known key is reversible over the IPv4 space.
 */
export function hashClientIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const secret =
    process.env.UNSUBSCRIBE_TOKEN_KEY &&
    process.env.UNSUBSCRIBE_TOKEN_KEY.length >= 16
      ? process.env.UNSUBSCRIBE_TOKEN_KEY
      : process.env.BLIND_INDEX_KEY && process.env.BLIND_INDEX_KEY.length >= 16
        ? process.env.BLIND_INDEX_KEY
        : null;
  if (!secret) return null;
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(secret, 'utf8'),
      Buffer.alloc(0),
      'consent-ip-v1',
      32,
    ),
  );
  return createHmac('sha256', key).update(ip).digest('hex').slice(0, 32);
}

/** A coarse browser family for the consent event (no version, no device). */
export function userAgentFamily(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const s = ua.toLowerCase();
  if (
    s.includes('googleimageproxy') ||
    s.includes('outlook') ||
    s.includes('yahoo')
  )
    return 'mail-client';
  if (s.includes('edg/')) return 'edge';
  if (s.includes('chrome/')) return 'chrome';
  if (s.includes('firefox/')) return 'firefox';
  if (s.includes('safari/')) return 'safari';
  return 'other';
}
