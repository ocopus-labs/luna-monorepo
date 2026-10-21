import type { OnboardingStepId } from '@ocopus/domain/browser';
import {
  deriveSteps,
  furthestOf,
  initialFeatures,
  nextStep,
  patchOnboarding,
  previousStep,
  resolveVisible,
  stepProgress,
  toPresentedError,
  visibleSteps,
  type BusinessRecord,
  type OnboardingPatch,
  type OnboardingState,
} from '@ocopus/client-core';
import { browserStaffClient } from '$lib/session/staff';
import { track } from '$lib/analytics/gate';

/**
 * The setup wizard's client state (PRD 02 §5.7). After the business exists
 * the server's onboarding state is the source of truth: every step change
 * and every skip awaits `PATCH …/onboarding`, and the step nav is derived
 * from the returned state. A failed sync doesn't block the user; it shows a
 * "Progress not saved" banner and is retried with the next change
 * (ONB-FR-24).
 */
export class Wizard {
  business = $state<BusinessRecord | null>(null);
  server = $state<OnboardingState>({});
  /** Enabled features, which decide the visible steps (ONB-FR-03). */
  features = $state<string[]>([]);
  current = $state<OnboardingStepId>('essentials');
  syncError = $state<string | null>(null);
  syncing = $state(false);
  /** Before the business exists: the type being chosen, for a preview of the steps. */
  draftType = $state('');
  #unsynced: OnboardingPatch = {};

  readonly visible = $derived(
    this.business
      ? visibleSteps(this.features)
      : visibleSteps(this.draftType ? initialFeatures(this.draftType) : ['menu', 'tables']),
  );
  readonly steps = $derived(
    deriveSteps({ ...this.server, currentStepId: this.current }, this.visible),
  );
  readonly progress = $derived(stepProgress(this.steps));
  readonly next = $derived(nextStep(this.current, this.visible));
  readonly previous = $derived(previousStep(this.current, this.visible));

  constructor(init: { business: BusinessRecord | null; state: OnboardingState }) {
    this.business = init.business;
    this.server = init.state;
    this.features = [...(init.state.selectedFeatures ?? init.business?.enabledFeatures ?? [])];
    this.current = init.business
      ? resolveVisible(init.state.currentStepId ?? 'features', this.visible)
      : 'essentials';
  }

  /** Send a partial state; merges the server's answer. False when it didn't save. */
  async sync(patch: OnboardingPatch): Promise<boolean> {
    if (!this.business) return true;
    const body = mergePatch(this.#unsynced, patch);
    this.syncing = true;
    try {
      const status = await patchOnboarding(browserStaffClient(), this.business.id, body);
      this.server = status.state;
      this.#unsynced = {};
      this.syncError = null;
      return true;
    } catch (error) {
      this.#unsynced = body;
      this.syncError = toPresentedError(error).message;
      return false;
    } finally {
      this.syncing = false;
    }
  }

  /** Retry whatever didn't save (the banner's Retry). */
  retrySync(): Promise<boolean> {
    return this.sync({});
  }

  /** Move to a step and record it (plus any step result in `extra`). */
  async go(step: OnboardingStepId, extra: OnboardingPatch = {}): Promise<void> {
    this.current = step;
    await this.sync({
      currentStepId: step,
      furthestStepId: furthestOf(this.server.furthestStepId, step),
      ...extra,
    });
  }

  /** Skip the current step (catalog/tables only); synced like Next (ONB-FR-24). */
  async skip(): Promise<void> {
    const step = this.current;
    const target = this.next;
    if (!target) return;
    const prior = this.server.skippedStepIds ?? [];
    const skipped = prior.includes(step) ? [...prior] : [...prior, step];
    await this.go(target, { skippedStepIds: skipped });
  }

  /** Mark a step done with its summary and move on. */
  async complete(summary: string | null, extra: OnboardingPatch = {}): Promise<void> {
    const step = this.current;
    const target = this.next;
    const skipped = (this.server.skippedStepIds ?? []).filter((s) => s !== step);
    const patch: OnboardingPatch = {
      ...extra,
      ...(summary ? { summaries: { ...extra.summaries, [step]: summary } } : {}),
      ...(step === 'catalog' || step === 'tables' || step === 'payment'
        ? { completed: { ...extra.completed, [step]: true } }
        : {}),
      ...(this.server.skippedStepIds?.includes(step) ? { skippedStepIds: skipped } : {}),
    };
    if (target) await this.go(target, patch);
    else await this.sync(patch);
    track('onboarding_step_completed', { step });
  }
}

function mergePatch(a: OnboardingPatch, b: OnboardingPatch): OnboardingPatch {
  return {
    ...a,
    ...b,
    ...(a.completed || b.completed ? { completed: { ...a.completed, ...b.completed } } : {}),
    ...(a.summaries || b.summaries ? { summaries: { ...a.summaries, ...b.summaries } } : {}),
  };
}
