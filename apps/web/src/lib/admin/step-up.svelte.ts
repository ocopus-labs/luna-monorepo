import { toPresentedError } from '@ocopus/client-core';

/**
 * Step-up 2FA for sensitive admin actions (platform-admin brief §8, D15).
 * The server answers `STEP_UP_REQUIRED` when the session hasn't entered a
 * code in the last 15 minutes; `withStepUp` then opens the one
 * `StepUpDialog` (mounted in the admin shell), and retries the action once
 * the code is accepted. Cancelling rethrows the original error, so the
 * calling dialog shows why nothing happened.
 */
class StepUpGate {
  open = $state(false);
  #resolve: ((ok: boolean) => void) | null = null;

  request(): Promise<boolean> {
    this.#resolve?.(false);
    this.open = true;
    return new Promise((resolve) => {
      this.#resolve = resolve;
    });
  }

  settle(ok: boolean) {
    if (!this.#resolve && !this.open) return;
    this.open = false;
    const resolve = this.#resolve;
    this.#resolve = null;
    resolve?.(ok);
  }
}

export const stepUpGate = new StepUpGate();

export const isStepUpRequired = (error: unknown) =>
  toPresentedError(error).code === 'STEP_UP_REQUIRED';

export async function withStepUp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isStepUpRequired(error)) throw error;
    const ok = await stepUpGate.request();
    if (!ok) throw error;
    return run();
  }
}
