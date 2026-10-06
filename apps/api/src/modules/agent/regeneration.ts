/**
 * What a regeneration actually does to a transcript.
 *
 * Extracted as a pure function for the same reason as `tool-router.core.ts` and
 * `agent-tools.core.ts`: `AgentChatService` cannot be loaded in a unit test
 * without dragging in the AI SDK's ESM entrypoints, and the rule this decides —
 * which turns survive — is worth pinning down independently of the streaming
 * machinery around it. It touches no I/O; the caller does the superseding.
 */

/** Just enough of a stored turn to decide what a regeneration keeps. */
export interface RegenerationTurn {
  id: string;
  role: 'user' | 'assistant';
}

/**
 * Discriminated on a string rather than an `ok: boolean`. This project compiles
 * with `strictNullChecks: false`, under which TypeScript widens boolean literal
 * types and stops narrowing the union — `plan.code` on the failure branch is
 * then an error even inside `if (!plan.ok)`.
 */
export type RegenerationPlan =
  | {
      outcome: 'proceed';
      /** Turns that survive, in order. */
      kept: number;
      /**
       * Whether the named turn is itself superseded. Drives the `seq` bound the
       * caller passes to `supersedeFrom`: inclusive means "this one too".
       */
      inclusive: boolean;
    }
  | {
      outcome: 'refused';
      code: 'MESSAGE_NOT_FOUND' | 'NOTHING_TO_REGENERATE';
    };

/**
 * Decide which turns a regeneration keeps.
 *
 * The named turn's meaning depends on why it was named:
 *
 *  - **assistant, alone** — "answer that again". The turn goes, and the run
 *    restarts from the question before it.
 *  - **user, alone** — "ask that again". The turn stays; only what followed it
 *    goes, because it *is* the question.
 *  - **anything, with a replacement** — edit-and-resend. The turn goes and the
 *    new message takes its place.
 *
 * Refuses rather than silently producing an empty conversation: regenerating
 * the first turn of a thread when that turn is an assistant message leaves no
 * question to ask, and sending nothing to the model would return an answer to
 * a prompt the operator never wrote.
 */
export function planRegeneration(
  history: readonly RegenerationTurn[],
  messageId: string,
  hasReplacement: boolean,
): RegenerationPlan {
  const index = history.findIndex((m) => m.id === messageId);
  if (index < 0) return { outcome: 'refused', code: 'MESSAGE_NOT_FOUND' };

  const inclusive = hasReplacement || history[index].role === 'assistant';
  const kept = inclusive ? index : index + 1;

  // A replacement question makes the surviving history irrelevant to this
  // check — the operator is supplying the prompt themselves.
  if (!hasReplacement && history[kept - 1]?.role !== 'user') {
    return { outcome: 'refused', code: 'NOTHING_TO_REGENERATE' };
  }

  return { outcome: 'proceed', kept, inclusive };
}
