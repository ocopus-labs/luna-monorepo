export interface OnlineOrderingConfig {
  enabled: boolean;
  acceptsDelivery: boolean;
  acceptsTakeaway: boolean;
  minOrderAmount: number;
  acceptedPaymentMethods: string[];
  estimatedPrepTime: number; // minutes
  authEnabled: boolean;
  /**
   * Whether a customer must OTP-verify their phone before checking out.
   * Defaults to false: a Google sign-in alone is enough. The phone number is
   * still collected on the checkout form (delivery needs it), just unverified.
   */
  requirePhoneVerification: boolean;
}

export interface OrderingSettings {
  selfOrderEnabled: boolean;
  requirePrepayment: boolean;
  onlineOrdering: OnlineOrderingConfig;
}

export const DEFAULT_ONLINE_ORDERING_CONFIG: OnlineOrderingConfig = {
  enabled: false,
  acceptsDelivery: false,
  acceptsTakeaway: true,
  minOrderAmount: 0,
  acceptedPaymentMethods: ['cash', 'online'],
  estimatedPrepTime: 30,
  authEnabled: false,
  requirePhoneVerification: false,
};

export const DEFAULT_ORDERING_SETTINGS: OrderingSettings = {
  selfOrderEnabled: false,
  requirePrepayment: false,
  onlineOrdering: DEFAULT_ONLINE_ORDERING_CONFIG,
};
