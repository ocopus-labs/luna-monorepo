/**
 * Boot check for the PII encryption key pair (customers-brief BE-CUS-14).
 *
 * FIELD_ENCRYPTION_KEY without BLIND_INDEX_KEY encrypts customer phones but
 * leaves every blind index empty, so each lookup misses and every checkout
 * creates a duplicate customer. BLIND_INDEX_KEY without FIELD_ENCRYPTION_KEY
 * stores plaintext beside indexes that would never match once encryption is
 * turned on. Both or neither, in every environment.
 */

type Env = Record<string, string | undefined>;

export function assertPiiKeysConsistent(env: Env = process.env): void {
  const hasEncKey = !!env.FIELD_ENCRYPTION_KEY;
  const hasIndexKey = !!env.BLIND_INDEX_KEY;
  if (hasEncKey === hasIndexKey) return;
  const [set, missing] = hasEncKey
    ? ['FIELD_ENCRYPTION_KEY', 'BLIND_INDEX_KEY']
    : ['BLIND_INDEX_KEY', 'FIELD_ENCRYPTION_KEY'];
  throw new Error(
    `PII_KEYS_INCOMPLETE: ${set} is set but ${missing} is not. ` +
      'Set both FIELD_ENCRYPTION_KEY and BLIND_INDEX_KEY, or neither ' +
      '(neither is only allowed outside production).',
  );
}
