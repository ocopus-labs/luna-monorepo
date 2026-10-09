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
 * Customer phone OTP sign-in is on unless `CUSTOMER_PHONE_OTP=off`. Honoured by
 * the customer auth config (sendOTP refuses) and by the boot check below.
 */
export function isCustomerPhoneOtpEnabled(env: Env = process.env): boolean {
  return (env.CUSTOMER_PHONE_OTP ?? '').trim().toLowerCase() !== 'off';
}

/**
 * In production the console sender would write OTP codes to the log instead of
 * sending them, so boot fails unless customer phone OTP is switched off.
 */
export function assertSmsSenderConfigured(env: Env = process.env): void {
  if (env.NODE_ENV !== 'production') return;
  if (!isCustomerPhoneOtpEnabled(env)) return;
  if (resolveSmsSenderName(env) === 'console') {
    throw new Error(
      'SMS_PROVIDER_NOT_CONFIGURED: SMS_SENDER resolves to the console sender in production, ' +
        'which cannot deliver customer OTP codes. Configure a real SMS provider, ' +
        'or set CUSTOMER_PHONE_OTP=off to disable customer phone sign-in.',
    );
  }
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
