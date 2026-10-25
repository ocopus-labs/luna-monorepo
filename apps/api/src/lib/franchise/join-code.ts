import { createHmac, hkdfSync, randomInt } from 'crypto';

/**
 * RX-35 (franchise-plan §2.2 step 3, §4): the short codes behind
 * `franchise_invites` of kind `outlet` (a franchisee joins a brand) and
 * `transfer` (a new owner takes an outlet).
 *
 * - 8 characters from a 31-character alphabet with no look-alikes (no 0/O, 1/I/L),
 *   so about 2^39 codes; shown once, typed by a person, case-insensitive.
 * - Only a keyed hash is stored (HMAC-SHA256 under an HKDF subkey of
 *   `BLIND_INDEX_KEY`, or `FRANCHISE_CODE_KEY`), so a database copy can't be
 *   brute-forced back into live codes the way a plain SHA-256 of 8 characters
 *   could. Single use, 7-day expiry and per-person throttling live in the
 *   service and controller.
 */
export const JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const JOIN_CODE_LENGTH = 8;
/** How long a join or transfer code can be accepted. */
export const JOIN_CODE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Looks (previews + accepts) one live code allows before it is burned. */
export const JOIN_CODE_MAX_ATTEMPTS = 20;

const DEV_FALLBACK = 'ocopus-dev-franchise-code-key-not-for-production';

function keyMaterial(): Buffer {
  const explicit = process.env.FRANCHISE_CODE_KEY;
  if (explicit && explicit.length >= 16) return Buffer.from(explicit, 'utf8');
  const blind = process.env.BLIND_INDEX_KEY;
  if (blind && blind.length >= 16) {
    return Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(blind, 'utf8'),
        Buffer.alloc(0),
        'franchise-code-v1',
        32,
      ),
    );
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'FRANCHISE_CODE_KEY (or BLIND_INDEX_KEY) must be set in production',
    );
  }
  return Buffer.from(DEV_FALLBACK, 'utf8');
}

/** A fresh code, e.g. `K7QM-2XRA` without the dash. */
export function generateJoinCode(): string {
  let out = '';
  for (let i = 0; i < JOIN_CODE_LENGTH; i++) {
    out += JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)];
  }
  return out;
}

/**
 * The code as typed, normalised: upper case, spaces and dashes dropped. Null
 * when it can't be a code (wrong length or a letter outside the alphabet),
 * so a malformed guess never reaches the database.
 */
export function normalizeJoinCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== JOIN_CODE_LENGTH) return null;
  for (const ch of code) if (!JOIN_CODE_ALPHABET.includes(ch)) return null;
  return code;
}

/** The stored form of a (normalised) code. `kind` keeps the two uses apart. */
export function hashJoinCode(
  code: string,
  kind: 'outlet' | 'transfer' | 'member',
): string {
  return createHmac('sha256', keyMaterial())
    .update(`${kind}:${code}`)
    .digest('hex');
}

/** `ABCD-EFGH` for display. */
export function formatJoinCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}
