import { createHash, createHmac } from 'crypto';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { normalizePhone } from 'src/lib/common/utils/phone.util';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import type { NotificationChannel } from '@ocopus/domain';

/**
 * Summary recipients' addresses (WA-03): our own users' phone numbers and
 * emails, stored encrypted (`encryptField`) with a keyed hash beside them
 * for STOP lookups and the per-business unique key. The hash is an HMAC
 * under `BLIND_INDEX_KEY` with its own prefix (so it can't be joined to the
 * customer blind indexes); a plain SHA-256 of a phone number would be
 * reversible by brute force. Without the key (local dev only) it falls back
 * to SHA-256 and production refuses.
 */

/** A WhatsApp number as E.164, or null when it isn't a valid number. */
export function normalizeWhatsappNumber(
  input: string | null | undefined,
): string | null {
  return normalizePhone(input);
}

export function normalizeRecipientEmail(input: string): string {
  return input.trim().toLowerCase();
}

export function notificationAddressHash(
  channel: NotificationChannel,
  normalized: string,
): string {
  const value = `notification-recipient:${channel}:${normalized}`;
  const key = process.env.BLIND_INDEX_KEY;
  if (key && key.length >= 32) {
    return createHmac('sha256', key).update(value).digest('hex');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'BLIND_INDEX_KEY is not configured; refusing to hash recipient addresses',
    );
  }
  return createHash('sha256').update(value).digest('hex');
}

/**
 * `+919876543210` → `+91 98•••• 3210` (§1.7): the country code, the first
 * two national digits and the last four. Anything shorter keeps only the
 * last four.
 */
export function maskWhatsappNumber(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  const digits = e164.replace(/\D/g, '');
  const last4 = digits.slice(-4);
  if (!parsed) return `•••• ${last4}`;
  const national = String(parsed.nationalNumber);
  if (national.length < 8) return `+${parsed.countryCallingCode} •••• ${last4}`;
  return `+${parsed.countryCallingCode} ${national.slice(0, 2)}•••• ${last4}`;
}

export function maskRecipientAddress(
  channel: NotificationChannel,
  address: string,
): string {
  return channel === 'whatsapp'
    ? maskWhatsappNumber(address)
    : maskEmail(address);
}
