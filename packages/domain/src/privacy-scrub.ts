/**
 * Free-text scrubbing shared by the API and the clients (PostHog plan §1.4):
 * the API masks provider and driver messages before they reach a screen, and
 * the product-analytics clients scrub error messages before they leave the
 * device. Moved here from the API's `pii-mask.ts`, which re-exports it.
 */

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
