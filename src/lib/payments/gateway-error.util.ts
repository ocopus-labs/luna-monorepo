import { BadRequestException, HttpException } from '@nestjs/common';

/**
 * Gateway SDK errors are not HttpExceptions. Razorpay's SDK rejects with a
 * plain object `{ statusCode, error: { code, description } }`; Stripe's errors
 * carry `statusCode` and `type`. Network failures have neither.
 */
export function gatewayErrorStatus(error: unknown): number | null {
  if (error instanceof HttpException) return error.getStatus();
  if (error && typeof error === 'object') {
    const e = error as { statusCode?: unknown; status?: unknown };
    const raw = e.statusCode ?? e.status;
    const n = typeof raw === 'string' ? Number(raw) : raw;
    if (typeof n === 'number' && Number.isInteger(n) && n >= 100 && n < 600)
      return n;
  }
  return null;
}

/**
 * True when the gateway definitively refused the request: a 4xx other than
 * 409 (Stripe: idempotent request still in flight) and 429 (rate limited).
 * Those two, 5xx and network errors are transient — the outcome is unknown
 * or a retry may succeed.
 */
export function isDefinitiveGatewayRejection(error: unknown): boolean {
  const status = gatewayErrorStatus(error);
  return (
    status !== null &&
    status >= 400 &&
    status < 500 &&
    status !== 409 &&
    status !== 429
  );
}

/** A human-readable reason from a Razorpay / Stripe / generic error. */
export function gatewayErrorMessage(error: unknown): string {
  if (typeof error === 'string' && error) return error;
  if (!error || typeof error !== 'object') return 'unknown gateway error';
  const e = error as {
    message?: unknown;
    error?: { description?: unknown; code?: unknown };
  };
  if (typeof e.error?.description === 'string') return e.error.description;
  if (typeof e.message === 'string' && e.message) return e.message;
  return 'unknown gateway error';
}

/** How long a single gateway call may take before its outcome is "unknown". */
export const GATEWAY_CALL_TIMEOUT_MS = 30_000;

/** A gateway call that didn't answer in time. Never definitive. */
export class GatewayTimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} did not answer within ${Math.round(ms / 1000)}s`);
    this.name = 'GatewayTimeoutError';
  }
}

/**
 * The gateway SDKs (Razorpay's axios client, Stripe) have no timeout we can
 * rely on; a hung call would outlive the refund lease. Race it against a
 * timer: on timeout the call may still complete at the gateway, so callers
 * must treat it as outcome-unknown.
 */
export async function withGatewayTimeout<T>(
  call: Promise<T>,
  label: string,
  ms = GATEWAY_CALL_TIMEOUT_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      call,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new GatewayTimeoutError(label, ms)),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Thrown by a gateway client when the business has no (usable) credentials
 * for it. A 400 to API callers, but for a refund already sent to the gateway
 * it is NOT proof the refund didn't happen — see PaymentService.
 */
export class GatewayCredentialsMissingException extends BadRequestException {
  constructor(provider: 'stripe' | 'razorpay') {
    super({
      code: 'GATEWAY_NOT_CONFIGURED',
      message: `${provider === 'stripe' ? 'Stripe' : 'Razorpay'} is not configured for this business`,
    });
  }
}
