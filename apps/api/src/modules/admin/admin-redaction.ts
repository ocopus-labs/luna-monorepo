import { decryptField } from 'src/lib/crypto/field-encryption';
import { maskEmail, maskPhone } from 'src/lib/common/utils/pii-mask';
import { asRecord } from './admin-shared';

/** Keys whose values never reach the console from a webhook payload. */
const REDACTED_PAYLOAD_KEYS = new Set([
  'email',
  'name',
  'phone',
  'phone_number',
  'customer_name',
  'customer_email',
  'billing',
  'address',
  'street',
  'zipcode',
  'tax_id',
  'customer_business_name',
  'card_last_four',
  'card_network',
  'card_type',
  'card_issuing_country',
  'card_holder_name',
  'payment_link',
  'invoice_url',
  // Razorpay and Stripe payloads (stored raw by their webhook handlers).
  'contact',
  'vpa',
  'last4',
  'receipt_email',
  'notes',
  'metadata',
  'shipping',
  'billing_details',
  'bank_account',
  'wallet',
  // Tenant audit `details` written by order flows.
  'customername',
  'customerphone',
  'customeremail',
  'deliveryaddress',
  'customer_phone',
]);

const EMAIL_RE = /[^\s@"',;<>()]+@[^\s@"',;<>()]+\.[^\s@"',;<>()]+/g;
// 10+ digits, optionally with a + and separators: a phone, a card or a UPI id.
const PHONE_RE = /\+?\d[\d\s-]{8,}\d/g;

/** A string with anything that looks like an email or phone masked. */
function scrubString(v: string): string {
  return v.replace(EMAIL_RE, '[redacted]').replace(PHONE_RE, '[redacted]');
}

/** A redacted key with a value: the value is replaced, whatever it is. */
function hidesValue(key: string, value: unknown): boolean {
  return (
    REDACTED_PAYLOAD_KEYS.has(key.toLowerCase()) &&
    value !== null &&
    value !== ''
  );
}

function redactObject(
  value: Record<string, unknown>,
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = hidesValue(k, v)
      ? '[redacted]'
      : redactWebhookPayload(v, depth + 1);
  }
  return out;
}

/** A webhook payload with customer contact, card and tax details masked. */
export function redactWebhookPayload(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[…]';
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => redactWebhookPayload(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    return redactObject(value as Record<string, unknown>, depth);
  }
  if (typeof value === 'string') return scrubString(value);
  return value;
}

/**
 * A staff actor on an admin list with the email masked (`a••••@x.in`),
 * as every console list shows it (CH-4c: the tenant audit list and the
 * activity feed returned it in full).
 */
export function maskedActor<T extends { email: string }>(
  user: T | null,
): T | null {
  return user ? { ...user, email: maskEmail(user.email) } : null;
}

/** Tenant audit `details` for the console: contact values scrubbed (D19). */
export function scrubbedAuditDetails(details: unknown) {
  return redactWebhookPayload(details) as Record<string, unknown> | null;
}

/** GSTIN masked for admin screens: first 2 and last 1 kept. */
export function maskGstin(gstin: string | null | undefined): string | null {
  if (!gstin) return null;
  if (gstin.length <= 3) return '•'.repeat(gstin.length);
  return gstin.slice(0, 2) + '•'.repeat(gstin.length - 3) + gstin.slice(-1);
}

/** A stored (encrypted) phone, masked; nothing from ciphertext. */
function maskedStoredPhone(phone: string): string | null {
  if (!phone) return null;
  const open = decryptField(phone);
  // A failed decrypt returns '' in production: no mask from ciphertext.
  return open ? maskPhone(open) : null;
}

function stringField(info: Record<string, unknown>, key: string): string {
  const v = info[key];
  return typeof v === 'string' ? v : '';
}

/**
 * End-customer contact on an admin order row (D19): name initial and a
 * masked phone, never the address, email or the order's tracking token.
 */
export function maskedOrderCustomer(
  customerInfo: unknown,
  deliveryAddress: string | null,
) {
  const info = asRecord(customerInfo);
  const name = stringField(info, 'name').trim();
  return {
    initial: name ? `${name[0].toUpperCase()}.` : null,
    phoneMasked: maskedStoredPhone(stringField(info, 'phone')),
    hasEmail: !!stringField(info, 'email'),
    hasDeliveryAddress: !!deliveryAddress,
  };
}
