export {
  encryptField,
  decryptField,
  blindIndex,
  encryptJsonField,
  decryptJsonField,
  isEncryptionEnabled,
  deriveSubkey,
} from './field-encryption';
export {
  buildEncryptedCustomerPii,
  decryptCustomerPii,
  customerPhoneIndex,
  customerPhoneWhere,
  customerEmailWhere,
  customerEmailIndex,
  normalizeCustomerEmail,
  resolveCustomerPhone,
  resolveCustomerPhoneOrThrow,
  phoneLast4,
  eraseCustomerPii,
  findOrCreateCustomerByPhone,
  ERASED_CUSTOMER_NAME,
} from './customer-pii';
export type {
  CustomerPiiInput,
  ResolvedCustomerPhone,
  EraseCustomerSelector,
} from './customer-pii';
export { assertPiiKeysConsistent } from './pii-keys';
export {
  isCiphertextEnvelope,
  getPiiDecryptFailureCount,
} from './field-encryption';
export {
  redactCustomerCopies,
  withdrawAndZeroForErase,
  ERASED_CUSTOMER_INFO,
} from './customer-copies';
export { backfillCustomerPhoneIndex } from './customer-phone-backfill';
export type { PhoneBackfillReport } from './customer-phone-backfill';
