/**
 * Shared customer-PII encryption helpers so every write path (CustomerService,
 * the customer-auth linker, online-order self-signup) produces the SAME shape:
 * encrypted phone/email/address/taxId plus the deterministic blind indexes used
 * for equality/search/dedup. Keeping this in one place is what stops a caller
 * from silently persisting plaintext, unindexed rows that other paths can't find.
 */
import {
  encryptField,
  encryptJsonField,
  decryptField,
  decryptJsonField,
  blindIndex,
  isEncryptionEnabled,
} from './field-encryption';
import { normalizePhone } from '../common/utils/phone.util';

/**
 * The value a phone blind index is computed from.
 *
 * `blindIndex` only lowercases and trims — an email normalizer, which leaves
 * `"+91 98765 43210"` and `"9876543210"` hashing differently even though they
 * are one handset. Folding to E.164 first is what makes the index a real dedup
 * key. Unparseable input falls back to the raw string so it still hashes to
 * something stable rather than throwing.
 */
function phoneIndexInput(phone: string): string {
  return normalizePhone(phone) ?? phone;
}

export interface CustomerPiiInput {
  phone?: string;
  email?: string | null;
  address?: unknown;
  taxId?: string | null;
}

/**
 * Encrypt the provided PII fields and (re)compute the phone/email blind indexes.
 * Only keys present in `fields` are written, so this serves both create and
 * partial update. With encryption disabled (dev, no key) values pass through as
 * plaintext and the indexes are null.
 */
export function buildEncryptedCustomerPii(
  fields: CustomerPiiInput,
): Record<string, unknown> {
  const enc = isEncryptionEnabled();
  const data: Record<string, unknown> = {};

  if (fields.phone !== undefined) {
    // Store the canonical form too, not just the index: a plaintext-mode
    // deployment dedups on the `phone` column via @@unique([restaurantId,
    // phone]), which only works if what lands there is canonical as well.
    const phone = normalizePhone(fields.phone) ?? fields.phone;
    data.phone = enc ? encryptField(phone) : phone;
    // The blind index is the only reliable equality/dedup key once phone is
    // encrypted with a random IV (same phone → different ciphertext).
    data.phoneIndex = blindIndex(phoneIndexInput(phone)) || null;
  }

  if (fields.email !== undefined) {
    if (fields.email) {
      data.email = enc ? encryptField(fields.email) : fields.email;
      data.emailIndex = blindIndex(fields.email) || null;
    } else {
      data.email = null;
      data.emailIndex = null;
    }
  }

  if (fields.address !== undefined) {
    data.address =
      fields.address == null
        ? null
        : enc
          ? encryptJsonField(fields.address)
          : fields.address;
  }

  if (fields.taxId !== undefined) {
    data.taxId = fields.taxId
      ? enc
        ? encryptField(fields.taxId)
        : fields.taxId
      : null;
  }

  return data;
}

/**
 * Decrypt a customer row's PII back to plaintext for API responses. Safe on
 * legacy plaintext rows and when encryption is disabled (values pass through).
 */
export function decryptCustomerPii<T extends Record<string, any>>(
  customer: T,
): T {
  if (!customer) return customer;
  return {
    ...customer,
    ...(customer.phone != null && { phone: decryptField(customer.phone) }),
    ...(customer.email != null && { email: decryptField(customer.email) }),
    ...(customer.taxId != null && { taxId: decryptField(customer.taxId) }),
    ...(customer.address != null && {
      address: decryptJsonField(customer.address),
    }),
  };
}

/**
 * The blind index to use for phone equality/dedup, or '' when encryption (or the
 * blind-index key) is not configured — in which case callers fall back to the
 * unique plaintext-phone constraint.
 */
export function customerPhoneIndex(phone: string): string {
  return isEncryptionEnabled() ? blindIndex(phoneIndexInput(phone)) : '';
}
