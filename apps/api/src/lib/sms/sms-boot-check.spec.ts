import {
  assertSmsSenderConfigured,
  isCustomerPhoneOtpEnabled,
  resolveSmsSenderName,
  shouldConsoleLogSmsBody,
} from './sms-boot-check';

describe('sms boot check', () => {
  it('resolves every SMS_SENDER value to the console sender today', () => {
    expect(resolveSmsSenderName({})).toBe('console');
    expect(resolveSmsSenderName({ SMS_SENDER: 'CONSOLE' })).toBe('console');
    expect(resolveSmsSenderName({ SMS_SENDER: 'twilio' })).toBe('console');
  });

  it('fails production boot on the console sender', () => {
    expect(() => assertSmsSenderConfigured({ NODE_ENV: 'production' })).toThrow(
      /^SMS_PROVIDER_NOT_CONFIGURED/,
    );
    expect(() =>
      assertSmsSenderConfigured({
        NODE_ENV: 'production',
        SMS_SENDER: 'console',
      }),
    ).toThrow(/SMS_PROVIDER_NOT_CONFIGURED/);
  });

  it('allows production boot when customer phone OTP is off', () => {
    expect(() =>
      assertSmsSenderConfigured({
        NODE_ENV: 'production',
        CUSTOMER_PHONE_OTP: 'off',
      }),
    ).not.toThrow();
    expect(() =>
      assertSmsSenderConfigured({
        NODE_ENV: 'production',
        CUSTOMER_PHONE_OTP: ' OFF ',
      }),
    ).not.toThrow();
  });

  it('never blocks boot outside production', () => {
    expect(() => assertSmsSenderConfigured({})).not.toThrow();
    expect(() =>
      assertSmsSenderConfigured({ NODE_ENV: 'development' }),
    ).not.toThrow();
  });

  it('treats phone OTP as on unless explicitly off', () => {
    expect(isCustomerPhoneOtpEnabled({})).toBe(true);
    expect(isCustomerPhoneOtpEnabled({ CUSTOMER_PHONE_OTP: 'on' })).toBe(true);
    expect(isCustomerPhoneOtpEnabled({ CUSTOMER_PHONE_OTP: 'off' })).toBe(
      false,
    );
  });

  it('lets the console sender log the body only in dev with the opt-in flag', () => {
    expect(shouldConsoleLogSmsBody({})).toBe(false);
    expect(shouldConsoleLogSmsBody({ SMS_CONSOLE_LOG_BODY: 'true' })).toBe(
      true,
    );
    expect(
      shouldConsoleLogSmsBody({
        NODE_ENV: 'production',
        SMS_CONSOLE_LOG_BODY: 'true',
      }),
    ).toBe(false);
    expect(
      shouldConsoleLogSmsBody({
        NODE_ENV: 'development',
        SMS_CONSOLE_LOG_BODY: 'false',
      }),
    ).toBe(false);
  });
});
