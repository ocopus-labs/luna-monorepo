export type PaymentProvider = 'stripe' | 'razorpay' | 'dodo';
export type PaymentMode = 'test' | 'live';

/**
 * Stored format in Restaurant.settings.paymentCredentials[provider].
 * Secret fields are encrypted at rest.
 */
export interface StoredPaymentCredential {
  enabled: boolean;
  mode: PaymentMode;
  // Public (plaintext)
  publishableKey?: string; // Stripe
  keyId?: string; // Razorpay
  // Secrets (encrypted at rest via encryptField)
  encryptedSecretKey?: string; // Stripe secret, Razorpay secret, Dodo API key
  encryptedWebhookSecret?: string; // Webhook signing secret
  // Metadata
  lastVerifiedAt?: string; // ISO string
  lastFour?: string; // Last 4 chars of secret key for display ("••••4242")
  updatedBy?: string;
  updatedAt?: string;
}

/**
 * Decrypted credential returned to services for gateway initialization.
 */
export interface DecryptedPaymentCredential {
  provider: PaymentProvider;
  enabled: boolean;
  mode: PaymentMode;
  publishableKey?: string;
  keyId?: string;
  secretKey?: string; // decrypted
  webhookSecret?: string; // decrypted
  /** Where the credential came from: `platform` is only ever Dodo (billing). */
  source: 'business' | 'platform';
}

/**
 * Masked credential returned to the frontend (no secrets).
 */
export interface MaskedPaymentCredential {
  provider: PaymentProvider;
  enabled: boolean;
  mode: PaymentMode;
  publishableKey?: string;
  keyId?: string;
  secretKeyLastFour?: string; // for display: "••••4242"
  hasSecretKey: boolean;
  hasWebhookSecret: boolean;
  lastVerifiedAt?: string;
  /** Stripe/Razorpay have no platform fallback (BE-RZP-20). */
  source: 'business' | 'none';
}
