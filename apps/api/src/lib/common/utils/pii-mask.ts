/**
 * Log-safe masks for end-customer and staff contact details (customers-brief
 * BE-CUS-29). Use these in every `logger.*` call that would otherwise print a
 * phone number or an email address.
 */

const MASK = '••••'; // ••••
const SHORT_MASK = '•••'; // •••

/**
 * `+91 98765 43210` → `•••• 3210`. Only the last 4 digits survive; every other
 * character (country code, separators, `whatsapp:` prefix) is dropped.
 * Empty/absent input gives `''`.
 */
export function maskPhone(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  const digits = String(value).replace(/\D/g, '');
  if (!digits) return String(value).trim() ? MASK : '';
  return `${MASK} ${digits.slice(-4)}`;
}

/**
 * `priya@gmail.com` → `p•••@gmail.com`. A value without a usable `@` gives
 * `•••`; empty/absent input gives `''`. Arrays (multi-recipient mail) are
 * masked element-wise and joined with `, `.
 */
export function maskEmail(
  value: string | readonly string[] | null | undefined,
): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    return (value as readonly string[]).map((v) => maskEmail(v)).join(', ');
  }
  const address = String(value).trim();
  if (!address) return '';
  const at = address.lastIndexOf('@');
  if (at <= 0) return SHORT_MASK;
  return `${address[0]}${SHORT_MASK}${address.slice(at)}`;
}

// Free-text scrubbing lives in `@ocopus/domain` (`privacy-scrub.ts`) so the
// product-analytics clients apply the same rules; re-exported for API callers.
export { looksLikeContactDetails, redactFreeText } from '@ocopus/domain';
