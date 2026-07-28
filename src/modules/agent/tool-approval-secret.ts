import { ServiceUnavailableException } from '@nestjs/common';

/**
 * Resolution of the tool-approval signing secret.
 *
 * Deliberately free of any `ai` import, for the same reason as
 * `tool-router.core.ts`: that package is ESM-only and cannot be loaded by the
 * CommonJS Jest transform, so logic that needs unit tests cannot live beside
 * the code that calls `streamText`.
 */

/** Matches the floor the other signing secrets use: 128 bits of entropy, hex. */
export const MIN_APPROVAL_SECRET_LENGTH = 32;

/**
 * Secret used to HMAC-sign tool-approval requests, so a client cannot forge an
 * approval for a tool the model never asked to run.
 *
 * Throws rather than returning undefined when it is missing. Passing undefined
 * is accepted by the SDK and silently drops the signature, which leaves the
 * approval gate looking identical while providing none of its guarantee — the
 * worst of the available failure modes, and the one this used to have.
 * `ApiKeyService.getInternalSecret` already fails closed on the same grounds.
 */
export function resolveToolApprovalSecret(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const secret = env.AI_TOOL_APPROVAL_SECRET;
  if (!secret || secret.length < MIN_APPROVAL_SECRET_LENGTH) {
    // Carries the same `code` `/status` reports, so the UI shows one message
    // for this deployment fault whichever endpoint surfaced it. Without the
    // code, a client hitting it mid-conversation fell through to the generic
    // "something went wrong" and the operator retried forever.
    throw new ServiceUnavailableException({
      code: 'NO_APPROVAL_SECRET',
      message:
        `The assistant is not configured: AI_TOOL_APPROVAL_SECRET must be set to at least ${MIN_APPROVAL_SECRET_LENGTH} characters. ` +
        'Without it, destructive tool approvals cannot be signed and would be forgeable.',
    });
  }
  return secret;
}
