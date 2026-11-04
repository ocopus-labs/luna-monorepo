/**
 * The `errorText` the SDK writes for a failure inside a stream (contract v1.7).
 *
 * The SDK routes three kinds of failure through the same `onError` formatter:
 * a provider/model error mid-stream, a tool call the model got wrong, and an
 * application-executed tool that threw. Only the first is an outage; the other
 * two belong on the tool step, in words the operator can act on ("Order not
 * found"). So:
 *
 *  - a `ToolExecutionFailure` (our tool wrapper's already-sanitised message)
 *    is returned as-is — it lands in the tool part's `errorText`, which is
 *    encrypted at rest;
 *  - an invalid or unknown tool call gets a fixed sentence;
 *  - every enabled model refusing before it answered is MODEL_UNAVAILABLE;
 *  - anything else is the provider: JSON `{ code: 'PROVIDER_ERROR', message }`
 *    so the client switches on `code` (PRD 15 AI-FR-14). Never the provider's
 *    raw text, which can quote the prompt back.
 *
 * Import-free so it is unit-testable without the ESM `ai` package.
 */
export const STREAM_ERROR_MESSAGE =
  "The assistant's AI service stopped responding. Your conversation is saved.";

export const MODEL_UNAVAILABLE_MESSAGE =
  "None of the assistant's AI models could take this question right now. Your question is saved.";

export const INVALID_TOOL_CALL_MESSAGE =
  "The assistant asked for this in a way the tool couldn't accept, so nothing was run.";

/** A tool's own failure, already reduced to operator-safe text. */
export class ToolExecutionFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolExecutionFailure';
  }
}

/** SDK errors that mean "the model called a tool badly", not an outage. */
const INVALID_TOOL_CALL_ERRORS = new Set([
  'AI_InvalidToolInputError',
  'AI_NoSuchToolError',
  'AI_ToolCallRepairError',
]);

/**
 * Every enabled model refused before answering (`ModelUnavailableError` from
 * the fallback middleware), possibly under the SDK's `RetryError` after its
 * one retry. Matched by name: this module stays import-free.
 */
export function isModelUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'ModelUnavailableError') return true;
  const last = (error as Error & { lastError?: unknown }).lastError;
  return error.name === 'AI_RetryError' && isModelUnavailable(last);
}

export function streamErrorText(error: unknown): string {
  if (error instanceof ToolExecutionFailure) return error.message;
  if (error instanceof Error && INVALID_TOOL_CALL_ERRORS.has(error.name)) {
    return INVALID_TOOL_CALL_MESSAGE;
  }
  // Not PROVIDER_ERROR: nothing was cut off mid-answer, so the client must
  // not offer "Interrupted … Regenerate" for a failure that repeats on every
  // try (the 2026-11-04 regenerate loop).
  if (isModelUnavailable(error)) {
    return JSON.stringify({
      code: 'MODEL_UNAVAILABLE',
      message: MODEL_UNAVAILABLE_MESSAGE,
    });
  }
  return JSON.stringify({
    code: 'PROVIDER_ERROR',
    message: STREAM_ERROR_MESSAGE,
  });
}

/** Persisted with a turn every model refused, so a reopened thread says why. */
export function modelUnavailablePart(): {
  type: 'data-turn-error';
  id: string;
  data: { code: string; message: string };
} {
  return {
    type: 'data-turn-error',
    id: 'model-unavailable',
    data: { code: 'MODEL_UNAVAILABLE', message: MODEL_UNAVAILABLE_MESSAGE },
  };
}
