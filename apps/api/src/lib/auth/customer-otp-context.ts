import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Carries per-request data into Better Auth's `sendOTP` callback.
 *
 * Better Auth invokes `sendOTP` with only `{ phoneNumber, code }` — it does not
 * pass the originating request, so the callback cannot see the caller's IP and
 * cannot apply an IP-scoped rate limit on its own.
 *
 * The middleware in front of the mounted handler runs the whole request inside
 * `runWithCustomerOtpContext`, so the callback can read the IP off the async
 * context instead. This avoids the alternative of duplicating OTP route
 * matching and phone parsing in middleware just to reach the limiter.
 */

export interface CustomerOtpContext {
  /** Resolved client IP, or null when only a loopback address was available. */
  ip: string | null;
  /**
   * The guest's language for the OTP SMS (i18n PR 5): the guest pages'
   * `ocopus-guest-locale` cookie, else the browser's Accept-Language.
   */
  locale?: string | null;
  /**
   * The guest device (`qr_did` cookie, else `x-device-id`), for the OTP
   * limiter's per-device cap (QA P0-2). Null without one.
   */
  deviceId?: string | null;
}

const storage = new AsyncLocalStorage<CustomerOtpContext>();

export function runWithCustomerOtpContext<T>(
  context: CustomerOtpContext,
  fn: () => T,
): T {
  return storage.run(context, fn);
}

/**
 * The current request's context, or undefined when called outside a request
 * (e.g. a background job triggering an OTP). Callers must tolerate undefined
 * rather than assume a request is always in flight.
 */
export function getCustomerOtpContext(): CustomerOtpContext | undefined {
  return storage.getStore();
}
