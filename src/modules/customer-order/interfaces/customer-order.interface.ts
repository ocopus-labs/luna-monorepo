export interface OnlineOrderingConfig {
  enabled: boolean;
  acceptsDelivery: boolean;
  acceptsTakeaway: boolean;
  minOrderAmount: number;
  acceptedPaymentMethods: string[];
  estimatedPrepTime: number; // minutes
  authEnabled: boolean;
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
};

export const DEFAULT_ORDERING_SETTINGS: OrderingSettings = {
  selfOrderEnabled: false,
  requirePrepayment: false,
  onlineOrdering: DEFAULT_ONLINE_ORDERING_CONFIG,
};
