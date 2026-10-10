/**
 * Pure boot-time checks for the SMS sender (customers-brief BE-CUS-10).
 * No Nest, no I/O: `main.ts` calls these from validateEnv and the specs call
 * them with a fake env.
 */

type Env = Record<string, string | undefined>;

/** The SMS senders this build can resolve `SMS_SENDER` to. */
export type SmsSenderName = 'console';

/**
 * What `SMS_SENDER` resolves to. Only the console sender exists today; every
 * value (including unset) falls back to it, which is exactly why production
 * must refuse to boot on it. Real providers (msg91, twilio) slot in here and in
 * SmsModule (BE-23).
 */
export function resolveSmsSenderName(env: Env = process.env): SmsSenderName {
  const selection = (env.SMS_SENDER ?? 'console').trim().toLowerCase();
  switch (selection) {
    case 'console':
      return 'console';
    default:
      return 'console';
  }
}

/**
 * Whether customer phone OTP sign-in may run. Off when `CUSTOMER_PHONE_OTP=off`,
 * and also off — fail closed — in production when the only sender is the
 * console one: it can't deliver a code, and the code must never reach a log
 * line instead (BE-CUS-10). Honoured by the customer auth config (sendOTP
 * refuses with `CUSTOMER_PHONE_OTP_DISABLED`).
 */
export function isCustomerPhoneOtpEnabled(env: Env = process.env): boolean {
  if ((env.CUSTOMER_PHONE_OTP ?? '').trim().toLowerCase() === 'off') return false;
  if (env.NODE_ENV === 'production' && resolveSmsSenderName(env) === 'console') {
    return false;
  }
  return true;
}

/**
 * The boot-time line for the SMS setup, or null when there is nothing to say.
 * Production with the console sender boots (staff sign-in, POS and email are
 * unaffected) but phone OTP is refused until a real provider is wired (BE-23).
 */
export function smsSenderBootWarning(env: Env = process.env): string | null {
  if (env.NODE_ENV !== 'production') return null;
  if ((env.CUSTOMER_PHONE_OTP ?? '').trim().toLowerCase() === 'off') return null;
  if (resolveSmsSenderName(env) !== 'console') return null;
  return (
    'SMS_PROVIDER_NOT_CONFIGURED: SMS_SENDER resolves to the console sender in production, ' +
    'which cannot deliver customer OTP codes, so customer phone sign-in is disabled. ' +
    'Configure a real SMS provider (BE-23), or set CUSTOMER_PHONE_OTP=off to silence this.'
  );
}

/**
 * Local-dev escape hatch: the console sender may print the message body (so a
 * developer can read the OTP) only outside production and only when
 * `SMS_CONSOLE_LOG_BODY=true`.
 */
export function shouldConsoleLogSmsBody(env: Env = process.env): boolean {
  return (
    env.NODE_ENV !== 'production' &&
    (env.SMS_CONSOLE_LOG_BODY ?? '').trim().toLowerCase() === 'true'
  );
}
