import {
  ONBOARDING_STEP_IDS,
  ONBOARDING_STEP_LABELS,
  getDefaultFeatures,
  isOnboardingStepId,
  type OnboardingStepId,
} from '@ocopus/domain/browser';
import type { OnboardingState } from './model';
import { m } from '@ocopus/i18n/messages';

/**
 * A step's name in the UI language (i18n PR 5); English is the domain's own
 * `ONBOARDING_STEP_LABELS`. Read at call time, so callers in markup follow a
 * language change.
 */
const STEP_WORDS = {
  essentials: m.onboarding_step_essentials,
  features: m.onboarding_step_features,
  // The web names this step by vertical (`stepLabel`); this default is the restaurant's.
  catalog: () => m.onboarding_step_catalog({ vertical: 'restaurant' }),
  tables: m.onboarding_step_tables,
  payment: m.onboarding_step_payment,
  launch: m.onboarding_step_launch,
} as const satisfies Record<keyof typeof ONBOARDING_STEP_LABELS, () => string>;
const stepWord = (id: keyof typeof ONBOARDING_STEP_LABELS): string => STEP_WORDS[id]();

/**
 * The wizard's step model (PRD 02 ONB-FR-03, -29, -30). Pure functions over
 * the server's onboarding state: what is shown is derived on every render,
 * never stored, and no count or percentage is ever sent to the API.
 */

export type StepState = 'done' | 'skipped' | 'current' | 'upcoming';

export interface DerivedStep {
  readonly id: OnboardingStepId;
  readonly label: string;
  readonly state: StepState;
  readonly summary: string | null;
  /** Can be opened from the step nav (reached, or the current step). */
  readonly reachable: boolean;
}

/** Steps whose "done" comes from `completed[step]`; the rest are done once passed. */
const COMPLETABLE: readonly OnboardingStepId[] = ['catalog', 'tables', 'payment'];

export const STEP_ORDER = (id: string): number =>
  (ONBOARDING_STEP_IDS as readonly string[]).indexOf(id);

/**
 * Visible steps for a set of enabled features: `catalog` only with `menu`
 * (services is deferred at launch), `tables` only with `tables`.
 */
export function visibleSteps(features: readonly string[]): OnboardingStepId[] {
  return ONBOARDING_STEP_IDS.filter((id) => {
    if (id === 'catalog') return features.includes('menu');
    if (id === 'tables') return features.includes('tables');
    return true;
  });
}

/** The first visible step at or after `id` (a hidden step resolves forward). */
export function resolveVisible(
  id: string | undefined,
  visible: readonly OnboardingStepId[],
  fallback: OnboardingStepId = 'essentials',
): OnboardingStepId {
  if (!id || !isOnboardingStepId(id)) return fallback;
  if (visible.includes(id)) return id;
  const order = STEP_ORDER(id);
  return visible.find((s) => STEP_ORDER(s) > order) ?? visible[visible.length - 1] ?? fallback;
}

export function nextStep(
  id: OnboardingStepId,
  visible: readonly OnboardingStepId[],
): OnboardingStepId | null {
  const i = visible.indexOf(id);
  return i >= 0 && i < visible.length - 1 ? (visible[i + 1] ?? null) : null;
}

export function previousStep(
  id: OnboardingStepId,
  visible: readonly OnboardingStepId[],
): OnboardingStepId | null {
  const i = visible.indexOf(id);
  return i > 0 ? (visible[i - 1] ?? null) : null;
}

/** The later of two step ids (for `furthestStepId`). */
export function furthestOf(a: string | undefined, b: string): string {
  if (!a || STEP_ORDER(a) < 0) return b;
  return STEP_ORDER(b) > STEP_ORDER(a) ? b : a;
}

/** Per-step state from the server state (ONB-FR-29). */
export function deriveSteps(
  state: OnboardingState,
  visible: readonly OnboardingStepId[],
): DerivedStep[] {
  const current = resolveVisible(state.currentStepId, visible);
  const furthest = state.furthestStepId ?? current;
  const furthestOrder = Math.max(STEP_ORDER(furthest), STEP_ORDER(current));
  const skipped = state.skippedStepIds ?? [];
  const completed = state.completed ?? {};

  return visible.map((id) => {
    const order = STEP_ORDER(id);
    const passed = order < furthestOrder;
    let stepState: StepState;
    if (id === current) stepState = 'current';
    else if (skipped.includes(id)) stepState = 'skipped';
    else if (COMPLETABLE.includes(id) ? completed[id] === true : id !== 'launch' && passed) {
      stepState = 'done';
    } else stepState = 'upcoming';
    return {
      id,
      label: stepWord(id),
      state: stepState,
      summary: state.summaries?.[id] ?? null,
      reachable: order <= furthestOrder,
    };
  });
}

export interface StepProgress {
  readonly done: number;
  readonly total: number;
  /** "3 of 6 steps done" */
  readonly label: string;
}

export function stepProgress(steps: readonly DerivedStep[]): StepProgress {
  const done = steps.filter((s) => s.state === 'done').length;
  return {
    done,
    total: steps.length,
    label: m.onboarding_steps_done({ done, total: steps.length }),
  };
}

export interface ResumeSummary {
  /** Null when `selectedFeatures` is absent: show `currentLabel` instead (ONB-FR-30). */
  readonly progress: StepProgress | null;
  readonly currentLabel: string;
  readonly skippedLabels: readonly string[];
  readonly steps: readonly DerivedStep[] | null;
}

/** Content of a dashboard resume card (ONB-FR-30). */
export function resumeSummary(state: OnboardingState): ResumeSummary {
  const features = state.selectedFeatures;
  const current = isOnboardingStepId(state.currentStepId) ? state.currentStepId : 'essentials';
  const skippedLabels = (state.skippedStepIds ?? [])
    .filter(isOnboardingStepId)
    .sort((a, b) => STEP_ORDER(a) - STEP_ORDER(b))
    .map((id) => stepWord(id));
  if (!features) {
    return {
      progress: null,
      currentLabel: stepWord(current),
      skippedLabels,
      steps: null,
    };
  }
  const visible = visibleSteps(features);
  const steps = deriveSteps(state, visible);
  return {
    progress: stepProgress(steps),
    currentLabel: stepWord(resolveVisible(current, visible)),
    skippedLabels,
    steps,
  };
}

/** Features a new business of `type` starts with (core + default extras). */
export function initialFeatures(type: string): string[] {
  return getDefaultFeatures(type);
}
