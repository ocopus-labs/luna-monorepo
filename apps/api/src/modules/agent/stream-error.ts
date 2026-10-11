/**
 * The `errorText` of a mid-stream `error` part (contract v1.7).
 *
 * Once the stream has started the status code is already sent, so the only way
 * to tell the client *what* failed is the error part. It used to be the SDK's
 * default "An error occurred." — or, worse, a provider's raw message, which can
 * quote the prompt back. Now it is JSON with a registered code, so the client
 * switches on `code` and never pattern-matches prose (PRD 15 AI-FR-14).
 *
 * Every mid-stream failure is reported as `PROVIDER_ERROR`: tool failures do
 * not reach here (they become `output-error` tool parts), so what is left is
 * the model call itself — the provider dropping, timing out or refusing.
 *
 * Import-free so it is unit-testable without the ESM `ai` package.
 */
export const STREAM_ERROR_MESSAGE =
  "The assistant's AI service stopped responding. Your conversation is saved.";

export function streamErrorText(error: unknown): string {
  void error;
  return JSON.stringify({
    code: 'PROVIDER_ERROR',
    message: STREAM_ERROR_MESSAGE,
  });
}
