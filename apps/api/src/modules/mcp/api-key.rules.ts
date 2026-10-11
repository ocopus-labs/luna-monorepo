import { BadRequestException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import {
  API_KEY_DEFAULT_EXPIRY_DAYS,
  API_KEY_DISPLAY_ID_LENGTH,
  API_KEY_INACTIVE_RETENTION_DAYS,
  API_KEY_MAX_EXPIRY_DAYS,
  API_KEY_TOKEN_PREFIX,
  type ApiKeyInactiveReason,
} from '@ocopus/domain';

/**
 * The pure rules behind API keys, kept out of `ApiKeyService` so each is
 * provable on its own: key shape, the expiry window, why a key is inactive,
 * which inactive keys still show, and the truncated caller address.
 */

export const DAY_MS = 86_400_000;

/** Lower-case letters and digits without look-alikes (no 0/o, 1/l/i). */
const PUBLIC_ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/**
 * A new key: `pos_k_<8-char public id>_<32 hex secret>` (BE-KEY-06).
 *
 * The display prefix is `pos_k_` + the public id. The id is random but is not
 * part of the secret, so showing it gives nothing towards guessing the key
 * (the old prefix was the first 6 hex of the secret itself, 24 bits of it).
 * The secret alone is 128 bits; lookup is by the SHA-256 of the whole key.
 */
export function mintRawKey(): { rawKey: string; displayPrefix: string } {
  const bytes = randomBytes(API_KEY_DISPLAY_ID_LENGTH);
  let id = '';
  for (const b of bytes)
    id += PUBLIC_ID_ALPHABET[b % PUBLIC_ID_ALPHABET.length];
  const displayPrefix = `${API_KEY_TOKEN_PREFIX}${id}`;
  const secret = randomBytes(16).toString('hex');
  return { rawKey: `${displayPrefix}_${secret}`, displayPrefix };
}

/** Cheap shape check before any hashing or lookup. Old and new keys both pass. */
export function looksLikeApiKey(raw: string): boolean {
  return (
    raw.startsWith(API_KEY_TOKEN_PREFIX) &&
    raw.length >= 30 &&
    raw.length <= 80 &&
    /^[A-Za-z0-9_]+$/.test(raw)
  );
}

/**
 * The expiry a new key gets (BE-KEY-14, D13): required, in the future, at
 * most a year away. One extra day of slack lets a "1 year" picked in the
 * business's timezone land on the last allowed day without a refusal.
 */
export function assertExpiry(expiresAt: Date, now = new Date()): Date {
  if (Number.isNaN(expiresAt.getTime()) || expiresAt <= now) {
    throw new BadRequestException({
      code: 'API_KEY_EXPIRY_INVALID',
      message: 'Choose an expiry date in the future.',
      details: { reason: 'past', maxDays: API_KEY_MAX_EXPIRY_DAYS },
    });
  }
  if (
    expiresAt.getTime() - now.getTime() >
    (API_KEY_MAX_EXPIRY_DAYS + 1) * DAY_MS
  ) {
    throw new BadRequestException({
      code: 'API_KEY_EXPIRY_INVALID',
      message: `A key can last at most ${API_KEY_MAX_EXPIRY_DAYS} days.`,
      details: { reason: 'too_far', maxDays: API_KEY_MAX_EXPIRY_DAYS },
    });
  }
  return expiresAt;
}

/**
 * The expiry a rotated key gets (BE-KEY-05): the old key's lifetime, counted
 * from now, never in the past and never past the one-year cap. A key minted
 * before expiry was required (no `expiresAt`) gets the default lifetime.
 */
export function rotatedExpiry(
  old: { createdAt: Date; expiresAt: Date | null },
  now = new Date(),
): Date {
  const lifetime = old.expiresAt
    ? old.expiresAt.getTime() - old.createdAt.getTime()
    : API_KEY_DEFAULT_EXPIRY_DAYS * DAY_MS;
  const clamped = Math.min(
    Math.max(lifetime, DAY_MS),
    API_KEY_MAX_EXPIRY_DAYS * DAY_MS,
  );
  return new Date(now.getTime() + clamped);
}

export function isExpired(expiresAt: Date | null, now = new Date()): boolean {
  return !!expiresAt && expiresAt <= now;
}

/** What the list knows about the business and the key's minter right now. */
export interface KeyStanding {
  /** The minter still belongs here with a role that may hold keys. */
  minterOk: boolean;
  hasPlan: boolean;
  businessBlocked: boolean;
}

/**
 * Why a key doesn't work, or null when it does (BE-KEY-02). Stored reasons
 * win (a revoked key stays revoked); then expiry, then the minter, then the
 * business-wide states, so the reason shown is the one to fix first.
 */
export function inactiveReasonOf(
  key: {
    isActive: boolean;
    inactiveReason: string | null;
    expiresAt: Date | null;
  },
  standing: KeyStanding,
  now = new Date(),
): ApiKeyInactiveReason | null {
  if (!key.isActive)
    return key.inactiveReason === 'rotated' ? 'rotated' : 'revoked';
  if (isExpired(key.expiresAt, now)) return 'expired';
  if (!standing.minterOk) return 'minter_removed';
  if (standing.businessBlocked) return 'business_status';
  if (!standing.hasPlan) return 'plan';
  return null;
}

/**
 * Whether an inactive key still shows on the list (D15): revoked, rotated and
 * expired keys for 90 days after they stopped; keys stopped by the minter,
 * plan or business stay, because those can come back.
 */
export function stillListed(
  key: { revokedAt: Date | null; updatedAt: Date; expiresAt: Date | null },
  reason: ApiKeyInactiveReason | null,
  now = new Date(),
): boolean {
  const cutoff = now.getTime() - API_KEY_INACTIVE_RETENTION_DAYS * DAY_MS;
  if (reason === 'revoked' || reason === 'rotated') {
    return (key.revokedAt ?? key.updatedAt).getTime() >= cutoff;
  }
  if (reason === 'expired') return (key.expiresAt?.getTime() ?? 0) >= cutoff;
  return true;
}

/**
 * The caller address kept on the key (BE-KEY-12): the network, not the host.
 * IPv4 → /24 (`203.0.113.0/24`), IPv6 → /48. Anything unparseable → null.
 */
export function truncateIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const v4 = ip.replace(/^::ffff:/i, '');
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4);
  if (m) {
    const parts = m.slice(1, 4).map(Number);
    if (parts.some((n) => n > 255)) return null;
    return `${parts.join('.')}.0/24`;
  }
  if (ip.includes(':')) {
    const [head] = ip.split('%');
    const groups = expandIpv6(head ?? '');
    if (!groups) return null;
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return null;
}

function expandIpv6(ip: string): string[] | null {
  if (!/^[0-9a-fA-F:]+$/.test(ip)) return null;
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const all = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (all.some((g) => g.length === 0 || g.length > 4)) return null;
  return all.map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''));
}
