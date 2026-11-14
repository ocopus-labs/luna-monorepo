/**
 * Setup-wizard progress, persisted on `Restaurant.onboardingState`.
 *
 * This is UI state, not domain state. It records where the user got to and
 * what they chose to skip -- the actual configuration those steps produce
 * (menu items, tables, tax settings) lives in its own tables and is the real
 * source of truth. Nothing here is aggregated over, which is why it is a JSON
 * blob rather than columns.
 *
 * Every field is optional: the wizard's shape changes over time, and a state
 * blob written by an older client must stay readable by a newer one.
 */
export interface OnboardingState {
  /** Step id the user was last on, e.g. 'menu'. Ids, not indices -- indices
   *  shift when a conditional step (tables) is hidden for a business type. */
  currentStepId?: string;
  /** Furthest step reached, so back-navigation doesn't lock later steps. */
  furthestStepId?: string;
  /** Step ids the user explicitly skipped, so the resume banner can name them. */
  skippedStepIds?: string[];
  /** Per-step completion flags, keyed by step id. */
  completed?: Record<string, boolean>;
  /** Human-readable per-step summaries shown on the review screen. */
  summaries?: Record<string, string>;
  /** Feature slugs picked on the features step. */
  selectedFeatures?: string[];
}

/**
 * CQ-13: what the business can sell right now, read from the catalog rows
 * (its own catalog and its brand's). The wizard's catalog step is done when
 * `items > 0`, whoever added them and whenever: a resumed wizard must not
 * forget a menu added in an earlier visit, or in Products.
 */
export interface OnboardingCatalogCount {
  /** Items not archived. */
  items: number;
  /** Categories holding at least one of those items. */
  categories: number;
}

export interface OnboardingStatus {
  state: OnboardingState;
  completedAt: Date | null;
  isComplete: boolean;
  catalog: OnboardingCatalogCount;
}

export const EMPTY_ONBOARDING_STATE: OnboardingState = {};

/** Wizard step ids, in order (PRD 02 ONB-FR-03). */
export const ONBOARDING_STEP_IDS = [
  'essentials',
  'features',
  'catalog',
  'tables',
  'payment',
  'launch',
] as const;

/**
 * The state a new business starts with. Creating the business IS the
 * essentials step, so it is complete and the wizard resumes at `features`,
 * with the type's default features pre-selected. Written by the server on
 * create so the client never seeds it (and a create retried from another
 * device resumes at the same place).
 */
export function initialOnboardingState(
  defaultFeatures: readonly string[],
): OnboardingState {
  return {
    currentStepId: 'features',
    furthestStepId: 'features',
    skippedStepIds: [],
    completed: { essentials: true },
    summaries: {},
    selectedFeatures: [...defaultFeatures],
  };
}
