export interface PlanFeatures {
  kitchenDisplay: boolean;
  analytics: 'basic' | 'advanced';
  inventory: boolean;
  expenses: boolean;
  api: boolean;
  whiteLabel: boolean;
  onlineOrdering: boolean;
  reviews: boolean;
  lanHub: boolean;
  accountingIntegrations: boolean;
  prioritySupport: boolean;
  franchise: boolean;
}

export interface SubscriptionLimits {
  maxLocations: number;
  maxTeamMembers: number;
  maxOrdersPerMonth: number;
}

export interface LimitCheckResult {
  allowed: boolean;
  current: number;
  limit: number;
  message?: string;
}
