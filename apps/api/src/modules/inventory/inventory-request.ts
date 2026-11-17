import type { Request } from 'express';
import type { FeatureOpenState } from 'src/lib/common';

/** The request the inventory controllers read: the guard-resolved member. */
export type InventoryRequest = Request & {
  businessUser?: {
    role?: string | null;
    /** BusinessAccessState: toggles, tier, grants, type (pricing v4 gates). */
    business?: FeatureOpenState | null;
  };
};
