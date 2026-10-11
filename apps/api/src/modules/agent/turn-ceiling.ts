/**
 * The per-turn token ceiling (BE-AI-07, decision D7): a turn that has spent
 * `ASSISTANT_TURN_TOKEN_CEILING` tokens across its model steps stops before
 * the next step and ends with `TURN_TOO_LARGE`. It still counts as one
 * message. Import-free (no `ai`) so the rules are unit-testable.
 */

export const TURN_TOO_LARGE_CODE = 'TURN_TOO_LARGE';

export const TURN_TOO_LARGE_MESSAGE =
  'That question needed too much work in one go. Try a narrower range or one item at a time.';

/** The slice of an SDK step the ceiling reads. */
export interface StepUsageLike {
  usage?: {
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
    totalTokens?: number | undefined;
  };
}

/** Tokens spent so far in this run, summed over its steps. */
export function turnTokens(steps: readonly StepUsageLike[]): number {
  let total = 0;
  for (const step of steps) {
    const u = step.usage;
    if (!u) continue;
    total +=
      typeof u.totalTokens === 'number'
        ? u.totalTokens
        : (u.inputTokens ?? 0) + (u.outputTokens ?? 0);
  }
  return total;
}

/**
 * Whether the run was ended by the ceiling rather than by finishing, pausing
 * for an approval or being stopped by the operator. Only then is the turn
 * marked `TURN_TOO_LARGE`.
 */
export function endedByCeiling(state: {
  ceilingHit: boolean;
  approvalPending: boolean;
  aborted: boolean;
}): boolean {
  return state.ceilingHit && !state.approvalPending && !state.aborted;
}

/** The persisted part and the live error text for a turn the ceiling ended. */
export function turnTooLargeParts(): {
  dataPart: {
    type: 'data-turn-error';
    id: string;
    data: { code: string; message: string };
  };
  errorText: string;
} {
  // The literal, not the constant: the error-code registry spec finds the
  // codes the API emits by reading `code: '…'` in source.
  const data = { code: 'TURN_TOO_LARGE', message: TURN_TOO_LARGE_MESSAGE };
  return {
    dataPart: { type: 'data-turn-error', id: 'turn-too-large', data },
    errorText: JSON.stringify(data),
  };
}
