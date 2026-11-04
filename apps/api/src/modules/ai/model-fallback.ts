import type { LanguageModelMiddleware } from 'ai';

/**
 * Model fallback inside one turn, and why a model failed.
 *
 * A provider error that arrives *before* the stream starts (an HTTP 4xx/5xx
 * on the request itself) has produced nothing the operator has seen, so the
 * same call can go to the next enabled model without duplicating any output.
 * That is what this middleware does. An error mid-stream is not retried here:
 * part of an answer is already on screen.
 *
 * It sits *inside* the PII firewall (`resolveModel` puts it last), so the
 * params it hands a fallback model are the already-masked ones, and the
 * firewall's restore step wraps whichever model answered. Nothing reaches a
 * provider by a different path.
 *
 * Import-free at runtime (type-only `ai` import) so Jest can load it.
 */

/** Why a model call failed, as far as the assistant cares. */
export type ModelFailureReason =
  | 'data-policy'
  | 'not-found'
  | 'auth'
  | 'credits'
  | 'rate-limited'
  | 'bad-request'
  | 'upstream'
  | 'network';

/** One plain sentence per reason, for Admin › AI. Never the provider's text. */
export const MODEL_FAILURE_TEXT: Readonly<Record<ModelFailureReason, string>> =
  {
    'data-policy':
      'No endpoint meets the zero-data-retention policy, so the provider refuses the request.',
    'not-found': 'The provider no longer serves this model.',
    auth: 'The provider rejected the key or the gateway token.',
    credits: 'The provider account is out of credits for this model.',
    'rate-limited': 'The provider is rate-limiting this model right now.',
    'bad-request':
      'The provider rejected the request (often an unsupported tool or parameter).',
    upstream: 'The provider had a server error.',
    network: 'The provider could not be reached.',
  };

/**
 * How long a model sits out after failing, by reason. A data-policy or auth
 * failure will not fix itself within a turn; a rate limit usually clears in
 * about a minute.
 */
export const COOLDOWN_MS: Readonly<Record<ModelFailureReason, number>> = {
  'data-policy': 30 * 60_000,
  'not-found': 30 * 60_000,
  auth: 10 * 60_000,
  credits: 30 * 60_000,
  'rate-limited': 60_000,
  'bad-request': 5 * 60_000,
  upstream: 30_000,
  network: 30_000,
};

interface ErrorLike {
  name?: unknown;
  statusCode?: unknown;
  responseBody?: unknown;
  isRetryable?: unknown;
  lastError?: unknown;
}

/** The provider error under an SDK `RetryError`, if that is what this is. */
function unwrap(error: unknown): ErrorLike | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as ErrorLike;
  if (e.name === 'AI_RetryError' && e.lastError) return unwrap(e.lastError);
  return e;
}

/**
 * Classify a provider failure. `null` for things that are not a provider
 * failure at all (an abort, a bug in our own code), which must not trigger a
 * fallback.
 *
 * The response body is read only to tell OpenRouter's data-policy 404 from a
 * plain "no such model": its text is OpenRouter's routing message, never the
 * prompt, and it is not stored or logged.
 */
export function classifyModelError(error: unknown): ModelFailureReason | null {
  const e = unwrap(error);
  // Aborts, timeouts and our own bugs are not a provider refusing.
  if (e?.name !== 'AI_APICallError') return null;
  if (typeof e.statusCode !== 'number') return 'network';
  if (e.statusCode === 404) return notFoundReason(e.responseBody);
  return reasonForStatus(e.statusCode);
}

const STATUS_REASONS: Readonly<Record<number, ModelFailureReason>> = {
  401: 'auth',
  402: 'credits',
  403: 'auth',
  429: 'rate-limited',
};

function reasonForStatus(status: number): ModelFailureReason {
  return STATUS_REASONS[status] ?? (status >= 500 ? 'upstream' : 'bad-request');
}

function notFoundReason(body: unknown): ModelFailureReason {
  const text = typeof body === 'string' ? body : '';
  return /data policy|zero data retention/i.test(text)
    ? 'data-policy'
    : 'not-found';
}

/** Every candidate failed (or none was left to try). */
export class ModelUnavailableError extends Error {
  readonly isRetryable: boolean;
  constructor(
    readonly reason: ModelFailureReason,
    readonly attempts: number,
  ) {
    super(MODEL_FAILURE_TEXT[reason]);
    this.name = 'ModelUnavailableError';
    // Only a transient reason is worth the SDK's one retry.
    this.isRetryable =
      reason === 'rate-limited' ||
      reason === 'upstream' ||
      reason === 'network';
  }
}

type WrapStreamOptions = Parameters<
  NonNullable<LanguageModelMiddleware['wrapStream']>
>[0];
type WrapGenerateOptions = Parameters<
  NonNullable<LanguageModelMiddleware['wrapGenerate']>
>[0];
/** The spec-level model the middleware sees (LanguageModelV4). */
export type SpecModel = WrapStreamOptions['model'];

export interface FallbackCandidate {
  providerSlug: string;
  modelId: string;
  model: SpecModel;
}

export interface FallbackEvents {
  /** A candidate failed before streaming; metadata only. */
  onFailure(candidate: FallbackCandidate, reason: ModelFailureReason): void;
  /** A candidate answered (called once per step). */
  onSuccess?(candidate: FallbackCandidate): void;
}

/**
 * Middleware that tries `candidates` in order. The first is the wrapped
 * model itself; the rest are only called when the ones before them fail
 * before streaming.
 *
 * Sticky for the life of the middleware (one turn): once a later candidate
 * answers, later steps of the same turn start from it instead of paying for
 * the failed one again.
 */
export function createModelFallback(
  candidates: readonly FallbackCandidate[],
  events: FallbackEvents,
): LanguageModelMiddleware {
  let start = 0;

  async function run<T>(
    first: () => PromiseLike<T>,
    call: (model: SpecModel) => PromiseLike<T>,
  ): Promise<T> {
    let last: ModelFailureReason = 'network';
    for (let i = start; i < candidates.length; i++) {
      const candidate = candidates[i];
      try {
        const result = await (i === 0 ? first() : call(candidate.model));
        start = i;
        events.onSuccess?.(candidate);
        return result;
      } catch (error) {
        const reason = classifyModelError(error);
        if (!reason) throw error;
        events.onFailure(candidate, reason);
        last = reason;
      }
    }
    throw new ModelUnavailableError(last, candidates.length - start);
  }

  return {
    wrapStream: ({ doStream, params }: WrapStreamOptions) =>
      run(doStream, (model) => model.doStream(params)),
    wrapGenerate: ({ doGenerate, params }: WrapGenerateOptions) =>
      run(doGenerate, (model) => model.doGenerate(params)),
  };
}
