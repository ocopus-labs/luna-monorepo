import { decryptField } from 'src/lib/crypto';

/**
 * The customer's GSTIN in plaintext, or null (BE-CUS-09). `Customer.taxId` is
 * AES-GCM ciphertext at rest (`iv:tag:data`), and the place-of-supply state
 * code is the first two digits of the *plaintext*, so it is decrypted first,
 * as `tax/utils/return-data.ts` does. A failed decrypt (wrong key) hands back
 * the `iv:tag:data` value; that is treated as unknown (null, a local buyer)
 * rather than letting base64 that happens to start with two digits pick a
 * random state.
 *
 * CH-5: moved out of `order.service.ts` unchanged; it re-exports it.
 */
export function plainCustomerGstin(
  stored: string | null | undefined,
): string | null {
  if (!stored) return null;
  const plain = decryptField(stored);
  return plain.includes(':') ? null : plain;
}
