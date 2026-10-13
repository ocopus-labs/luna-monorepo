import createClient, { type Client, type ClientOptions } from 'openapi-fetch';
import { isErrorCode, type ErrorCode } from '@ocopus/domain/browser';
import type { paths } from './schema';

/**
 * The normalised API error (PRD 00 §7.1). Built from the parsed body that
 * `AllExceptionsFilter` writes (`{ statusCode, message: string[], error, code? }`)
 * and the `Retry-After` header. Network failures and timeouts are `status: 0`.
 */
export class ApiError extends Error {
  readonly status: number;
  /** Machine-readable code; a registered `ErrorCode` when the API sent one. */
  readonly code?: ErrorCode | (string & {});
  readonly details?: unknown;
  readonly retryAfterSeconds?: number;

  constructor(init: {
    status: number;
    message: string;
    code?: string;
    details?: unknown;
    retryAfterSeconds?: number;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.retryAfterSeconds = init.retryAfterSeconds;
  }

  /** True when `code` is one the error-code registry knows. */
  get isKnownCode(): boolean {
    return isErrorCode(this.code);
  }
}

const STATUS_TEXT: Record<number, string> = {
  0: 'Network error',
  401: 'Not signed in',
  403: 'Not allowed',
  404: 'Not found',
  429: 'Too many requests',
};

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.round((at - Date.now()) / 1000));
}

/** Turn a non-2xx response and its parsed body into an `ApiError`. */
export function toApiError(response: Response, body: unknown): ApiError {
  const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const raw = data.message;
  const message = Array.isArray(raw)
    ? raw.map(String).join('; ')
    : typeof raw === 'string' && raw
      ? raw
      : typeof body === 'string' && body
        ? body
        : STATUS_TEXT[response.status] ?? `Request failed (${response.status})`;
  const retryAfterSeconds =
    parseRetryAfter(response.headers.get('Retry-After')) ??
    (typeof data.retryAfter === 'number' ? data.retryAfter : undefined);
  return new ApiError({
    status: response.status,
    message,
    code: typeof data.code === 'string' ? data.code : undefined,
    details: data.details,
    retryAfterSeconds,
  });
}

export type ApiClient = Client<paths>;

export interface ApiClientOptions {
  /** API origin plus prefix, e.g. `${PUBLIC_API_BASE}` = `https://api.example.com`. */
  baseUrl: string;
  /** Custom fetch (SvelteKit's `fetch` in load functions, or a test double). */
  fetch?: (input: Request) => Promise<Response>;
  headers?: ClientOptions['headers'];
  /**
   * Cookie policy. Default `include` (staff and customer sessions); a public
   * kiosk screen passes `omit` so it is always anonymous (brief §4.1.1).
   */
  credentials?: RequestCredentials;
}

/**
 * A typed client for the API. Session cookies are always sent
 * (`credentials: 'include'`) and nothing is cached by the browser
 * (`cache: 'no-store'`): freshness is the query layer's job, never a shared
 * GET cache.
 *
 * ```ts
 * const api = createApiClient({ baseUrl: PUBLIC_API_BASE });
 * const quote = await unwrap(
 *   api.POST('/api/v1/business/{businessId}/orders/quote', {
 *     params: { path: { businessId } },
 *     body: { items },
 *   }),
 * );
 * ```
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  return createClient<paths>({
    baseUrl: options.baseUrl.replace(/\/+$/, ''),
    credentials: options.credentials ?? 'include',
    cache: 'no-store',
    headers: options.headers,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}

/**
 * Resolve an openapi-fetch call to its data, throwing `ApiError` for any
 * non-2xx response or network failure.
 */
export async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  let result: { data?: T; error?: unknown; response: Response };
  try {
    result = await call;
  } catch (cause) {
    const err = new ApiError({ status: 0, message: STATUS_TEXT[0] });
    (err as { cause?: unknown }).cause = cause;
    throw err;
  }
  if (!result.response.ok) throw toApiError(result.response, result.error);
  return result.data as T;
}
