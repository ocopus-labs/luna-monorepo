import { parsePhoneNumberFromString } from 'libphonenumber-js';

/**
 * Phone numbers reach us in whatever shape the customer typed: `9876543210`,
 * `+91 98765 43210`, `09876543210`. Those are the same handset, but as raw
 * strings they are three different values — and every identity, dedup, and
 * rate-limit decision in this codebase keys off the string.
 *
 * Left un-normalized that means three `Customer` rows for one person (split
 * order history and loyalty), three separate first-order coupon claims, and an
 * OTP rate limit that resets whenever you add a space. Normalizing to E.164 at
 * every boundary is what collapses them back into one identity.
 *
 * E.164 is also what SMS gateways require, so a number that survives this is a
 * number that can actually be delivered to.
 */

/**
 * The region used to interpret numbers typed without a country code.
 *
 * Most customers type their national number, so a default is unavoidable.
 * `IN` matches the placeholders throughout the UI; override per deployment via
 * `DEFAULT_PHONE_REGION` (an ISO 3166-1 alpha-2 code).
 */
export function defaultPhoneRegion(): string {
  return (process.env.DEFAULT_PHONE_REGION || 'IN').toUpperCase();
}

/**
 * Normalize to E.164 (`+919876543210`), or `null` when the input is not a valid
 * number in the given region.
 *
 * Returning `null` rather than the original string is deliberate: a caller that
 * silently fell back to the raw input would reintroduce exactly the duplicate
 * identities this exists to prevent.
 */
export function normalizePhone(
  input: string | null | undefined,
  region: string = defaultPhoneRegion(),
): string | null {
  if (!input) return null;

  const trimmed = input.trim();
  if (!trimmed) return null;

  try {
    // A leading `+` already carries the country code, so the region hint is
    // ignored by the parser in that case.
    const parsed = parsePhoneNumberFromString(
      trimmed,
      region as Parameters<typeof parsePhoneNumberFromString>[1],
    );
    return parsed?.isValid() ? parsed.number : null;
  } catch {
    // The parser throws on malformed region codes rather than returning
    // undefined; treat that the same as an unparseable number.
    return null;
  }
}

/** Whether `input` is a valid phone number in the given region. */
export function isValidPhone(
  input: string | null | undefined,
  region: string = defaultPhoneRegion(),
): boolean {
  return normalizePhone(input, region) !== null;
}

/**
 * Normalize for use as a lookup/dedup/rate-limit key, falling back to a
 * whitespace-stripped form when the number cannot be parsed.
 *
 * Unlike `normalizePhone`, this never returns null: a rate limiter still has to
 * bucket junk input somewhere, and bucketing it under the raw string would let
 * `"abc "` and `"abc"` count separately. Do not use this for persistence — an
 * unparseable value should be rejected there, not stored.
 */
export function phoneKey(input: string): string {
  return normalizePhone(input) ?? input.replace(/\s+/g, '').toLowerCase();
}
