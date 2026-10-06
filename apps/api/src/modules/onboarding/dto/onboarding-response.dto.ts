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

export class OnboardingStatusDto {
  state: OnboardingStateDto;
  completedAt?: Date | null;
  isComplete: boolean;
}

export class IncompleteOnboardingBusinessDto {
  id: string;
  name: string;
  slug: string;
  type: string;
  state: OnboardingStateDto;
}

export class IncompleteOnboardingListDto {
  businesses: IncompleteOnboardingBusinessDto[];
}
