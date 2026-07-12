// Mock better-auth and its sub-packages before any imports
jest.mock('better-auth', () => ({
  betterAuth: jest.fn(() => ({
    handler: jest.fn(),
    api: {},
  })),
}));
jest.mock('better-auth/adapters/prisma', () => ({
  prismaAdapter: jest.fn(() => ({})),
}));
jest.mock('better-auth/plugins', () => ({
  phoneNumber: jest.fn(() => ({})),
}));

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
});
