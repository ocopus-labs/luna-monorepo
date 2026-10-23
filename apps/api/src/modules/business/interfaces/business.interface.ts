import { Restaurant, BusinessUser } from '@prisma/client';
import type { FeatureTier } from '@ocopus/domain';

export interface BusinessAddress {
  street: string;
  city: string;
  state: string;
  country: string;
  postalCode: string;
  coordinates?: {
    lat: number;
    lng: number;
  };
}

export interface BusinessContact {
  email: string;
  phone: string;
  website?: string;
  socialMedia?: {
    facebook?: string;
    instagram?: string;
    twitter?: string;
  };
}

export interface BusinessSettings {
  timezone: string;
  currency: string;
  taxRate: string;
  businessHours?: {
    [day: string]: {
      open: string;
      close: string;
      isClosed?: boolean;
    };
  };
  features?: string[];
}

export interface BusinessInfo {
  type: string;
  subType?: string;
  metadata?: Record<string, unknown>;
}

export interface BusinessSubscription {
  plan: string;
  status: string;
  expiresAt?: Date;
  features?: string[];
}

export type Business = Restaurant;

export interface BusinessWithUsers extends Business {
  businessUsers: BusinessUser[];
}

/** A `GET /business` row: the business and the caller's effective access. */
export type BusinessListItem = Business & {
  role: string;
  franchiseAccess: boolean;
};

/** The plan summary in the business context (pa24 banners). */
export interface BusinessPlanSummary {
  planSlug: string;
  planName: string;
  tier: FeatureTier;
  entitled: 'paid' | 'comp' | 'trial' | 'grace' | 'free';
  status: string;
  source: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  trialEndsAt: Date | null;
  compUntil: Date | null;
  pastDueEndsAt: Date | null;
  pendingPlanName: string | null;
  pendingPlanEffectiveAt: Date | null;
  graceExpiresAt: Date | null;
  /** Live per-business feature grants (pricing v3 §2.2). */
  grants: string[];
  /** The tier a `tier:` grant raised `tier` to; null when none did. */
  grantedTier: FeatureTier | null;
  /** The earliest end among the live grants. */
  grantsValidUntil: Date | null;
  /** Live grandfather / comp grants that end, soonest first (P3 notice). */
  endingGrants: Array<{
    slug: string;
    source: string;
    expiresAt: Date;
    createdAt: Date;
  }>;
}

/** `GET /business/slug/:slug/context` before the controller shapes it. */
export interface BusinessContext {
  business: Business;
  role: string;
  billing: BusinessPlanSummary;
  effectivePermissions: string[];
  franchiseAccess: boolean;
}
