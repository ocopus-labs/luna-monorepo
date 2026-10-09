// Mock better-auth and its sub-packages before any imports
jest.mock('better-auth', () => ({
  betterAuth: jest.fn(() => ({
    handler: jest.fn(),
    api: {},
  })),
  APIError: class APIError extends Error {
    constructor(
      public status: string,
      public body: { message?: string; code?: string } = {},
    ) {
      super(body.message);
    }
  },
}));
jest.mock('better-auth/adapters/prisma', () => ({
  prismaAdapter: jest.fn(() => ({})),
}));
jest.mock('better-auth/plugins', () => ({
  phoneNumber: jest.fn(() => ({})),
}));

import { phoneNumber } from 'better-auth/plugins';
import { createCustomerAuthConfig } from './customer-auth.config';
import type { SmsSender } from '../sms/sms-sender.interface';
import type { CustomerOtpRateLimiter } from './customer-otp-rate-limiter';

const mockPrisma: any = {};
const mockSmsSender: SmsSender = {
  send: jest.fn().mockResolvedValue({ messageId: 'test' }),
};
const mockRateLimiter = {
  assertCanSend: jest.fn(),
} as unknown as CustomerOtpRateLimiter;

describe('createCustomerAuthConfig', () => {
  const savedSecret = process.env.CUSTOMER_AUTH_SECRET;
  afterEach(() => {
    if (savedSecret === undefined) delete process.env.CUSTOMER_AUTH_SECRET;
    else process.env.CUSTOMER_AUTH_SECRET = savedSecret;
  });

  it('throws when CUSTOMER_AUTH_SECRET missing', () => {
    delete process.env.CUSTOMER_AUTH_SECRET;
    expect(() =>
      createCustomerAuthConfig(mockPrisma, mockSmsSender, mockRateLimiter),
    ).toThrow(/CUSTOMER_AUTH_SECRET/);
  });

  it('constructs a Better Auth instance with customer-scoped configuration', () => {
    process.env.CUSTOMER_AUTH_SECRET = 'test-secret-32-chars-min!!!!!!!!';
    const auth = createCustomerAuthConfig(
      mockPrisma,
      mockSmsSender,
      mockRateLimiter,
    );
    // Better Auth's returned object exposes an `api` namespace and a `handler`.
    // We verify the construction succeeded (no throw) and essential shape exists.
    expect(auth).toBeDefined();
    expect(typeof auth.handler).toBe('function');
    expect(auth.api).toBeDefined();
  });

  describe('sendOTP and CUSTOMER_PHONE_OTP (BE-CUS-10)', () => {
    const savedOtp = process.env.CUSTOMER_PHONE_OTP;
    afterEach(() => {
      if (savedOtp === undefined) delete process.env.CUSTOMER_PHONE_OTP;
      else process.env.CUSTOMER_PHONE_OTP = savedOtp;
      jest.clearAllMocks();
    });

    type SendOtp = (a: { phoneNumber: string; code: string }) => Promise<void>;
    const send = (mockSmsSender as unknown as { send: jest.Mock }).send;
    const assertCanSend = (
      mockRateLimiter as unknown as { assertCanSend: jest.Mock }
    ).assertCanSend;

    const sendOTP = () => {
      process.env.CUSTOMER_AUTH_SECRET = 'test-secret-32-chars-min!!!!!!!!';
      createCustomerAuthConfig(mockPrisma, mockSmsSender, mockRateLimiter);
      const calls = (phoneNumber as jest.Mock).mock.calls as Array<
        [{ sendOTP: SendOtp }]
      >;
      return calls[calls.length - 1][0].sendOTP;
    };

    it('sends the OTP when phone OTP is on', async () => {
      delete process.env.CUSTOMER_PHONE_OTP;
      await sendOTP()({ phoneNumber: '+919876543210', code: '482913' });
      expect(send).toHaveBeenCalledTimes(1);
      const [sent] = send.mock.calls[0] as [{ to: string; body: string }];
      expect(sent.to).toBe('+919876543210');
      expect(sent.body).toContain('482913');
    });

    it('refuses with CUSTOMER_PHONE_OTP_DISABLED and sends nothing when off', async () => {
      process.env.CUSTOMER_PHONE_OTP = 'off';
      await expect(
        sendOTP()({ phoneNumber: '+919876543210', code: '482913' }),
      ).rejects.toMatchObject({
        status: 'FORBIDDEN',
        body: { code: 'CUSTOMER_PHONE_OTP_DISABLED' },
      });
      expect(send).not.toHaveBeenCalled();
      expect(assertCanSend).not.toHaveBeenCalled();
    });
  });
});
