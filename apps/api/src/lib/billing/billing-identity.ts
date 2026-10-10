import { decryptField, encryptField } from 'src/lib/crypto/field-encryption';

/**
 * The billing GSTIN and legal name on `subscriptions` are personal data for
 * a sole proprietor (a GSTIN embeds the holder's PAN), so they are stored
 * with the same field encryption as `Customer.taxId`. Nothing looks them up
 * by equality (trial de-duplication uses `trial_grants.gstin_key`), so
 * random-IV ciphertext is fine. `decryptField` passes legacy plaintext
 * through.
 */
export function sealBillingField(
  value: string | null | undefined,
): string | null {
  return value ? encryptField(value) : null;
}

export function openBillingField(
  value: string | null | undefined,
): string | null {
  return value ? decryptField(value) || null : null;
}
