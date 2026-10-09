import {
  smsSenderBootWarning,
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

  it('fails closed in production on the console sender: phone OTP off, boot warns', () => {
    const prod = { NODE_ENV: 'production' };
    expect(isCustomerPhoneOtpEnabled(prod)).toBe(false);
    expect(isCustomerPhoneOtpEnabled({ ...prod, SMS_SENDER: 'console' })).toBe(false);
    expect(smsSenderBootWarning(prod)).toMatch(/^SMS_PROVIDER_NOT_CONFIGURED/);
  });

  it('says nothing in production when phone OTP is explicitly off', () => {
    expect(
      smsSenderBootWarning({ NODE_ENV: 'production', CUSTOMER_PHONE_OTP: ' OFF ' }),
    ).toBeNull();
  });

  it('keeps phone OTP on outside production unless explicitly off', () => {
    expect(isCustomerPhoneOtpEnabled({})).toBe(true);
    expect(isCustomerPhoneOtpEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(isCustomerPhoneOtpEnabled({ CUSTOMER_PHONE_OTP: 'on' })).toBe(true);
    expect(isCustomerPhoneOtpEnabled({ CUSTOMER_PHONE_OTP: 'off' })).toBe(false);
    expect(smsSenderBootWarning({})).toBeNull();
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
