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

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
/** A run of 7+ digits, optionally spaced/dashed: phones, card and account numbers. */
const LONG_DIGITS_RE = /\+?\d(?:[\s-]?\d){6,}/g;
const QUOTED_RE = /(["'`])(?:(?!\1).){1,200}\1/g;

/**
 * Scrub free text that may echo a provider's or driver's message before it
 * reaches a screen: emails, long digit runs (phones, card or account
 * numbers) and quoted values (argument echoes) become placeholders.
 */
export function redactFreeText(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .replace(EMAIL_RE, '[email]')
    .replace(QUOTED_RE, '[value]')
    .replace(LONG_DIGITS_RE, '[number]');
}

/** True when free text looks like it carries an email or a phone number. */
export function looksLikeContactDetails(value: string): boolean {
  EMAIL_RE.lastIndex = 0;
  LONG_DIGITS_RE.lastIndex = 0;
  return EMAIL_RE.test(value) || LONG_DIGITS_RE.test(value);
}
