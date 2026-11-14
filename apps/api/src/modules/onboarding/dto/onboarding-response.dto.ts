/** Response shapes for the onboarding routes (OpenAPI only). */

export class OnboardingStateDto {
  /** Step id the user was last on (`essentials`, `features`, …). */
  currentStepId?: string;
  furthestStepId?: string;
  skippedStepIds?: string[];
  /** Per-step completion flags, keyed by step id. */
  completed?: Record<string, boolean>;
  /** Per-step summaries for the review screen, keyed by step id. */
  summaries?: Record<string, string>;
  selectedFeatures?: string[];
}

/** CQ-13: the business's sellable catalog, counted on the server. */
export class OnboardingCatalogCountDto {
  /** Items not archived (own catalog and brand catalog). */
  items: number;
  /** Categories holding at least one of those items. */
  categories: number;
}

export class OnboardingStatusDto {
  state: OnboardingStateDto;
  completedAt?: Date | null;
  isComplete: boolean;
  /** Drives the catalog step's "done" and summary (not the stored state). */
  catalog: OnboardingCatalogCountDto;
}

export class IncompleteOnboardingBusinessDto {
  id: string;
  name: string;
  slug: string;
  type: string;
  state: OnboardingStateDto;
  catalog: OnboardingCatalogCountDto;
}

export class IncompleteOnboardingListDto {
  businesses: IncompleteOnboardingBusinessDto[];
}
