/**
 * F-16: a precise card number (PAN) scan for leak checks in tests.
 *
 * A bare `/\d{12,19}/` also matches a random UUID whose last group happens
 * to be twelve decimal digits (`…-489605332205`, about 1 UUID in 280), which
 * made the offline drill flaky. This scan:
 * 1. drops every UUID first (a UUID is never a card number, even when two of
 *    its groups read as a hyphen-grouped one);
 * 2. takes each run of 13–19 digits, optionally grouped by single spaces or
 *    hyphens (`4111 1111 1111 1111`), that starts 2–9, touches no other
 *    digit and is not the fraction of a number. No card in use is shorter
 *    (twelve digits is a bank RRN or UPI reference) or starts 0 or 1 (epoch
 *    milliseconds such as `1793072756215`); `0.7000000000000455` is a float
 *    artefact;
 * 3. keeps it only when it passes the Luhn check every issued PAN passes.
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const DIGIT_RUN = /(?<!\d|\d\.)[2-9](?:[ -]?\d){12,18}(?!\d)/g;

/** The Luhn (mod 10) check digit test. */
export function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Every card number in `text`, as bare digits (empty when none). */
export function cardNumbersIn(text: string): string[] {
  const scrubbed = text.replace(UUID, ' ');
  return [...scrubbed.matchAll(DIGIT_RUN)]
    .map((m) => m[0].replace(/\D/g, ''))
    .filter(luhnValid);
}
