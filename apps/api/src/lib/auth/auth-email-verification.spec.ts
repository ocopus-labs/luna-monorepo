/**
 * Sign-up email verification by code (decision 2026-10-06), on a real Better
 * Auth instance from our config, backed by Better Auth's in-memory adapter.
 */
const memoryDb: Record<string, unknown[]> = {
  user: [],
  session: [],
  account: [],
  verification: [],
  twoFactor: [],
};
jest.mock('better-auth/adapters/prisma', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { memoryAdapter } = require('better-auth/adapters/memory');
  return { prismaAdapter: () => memoryAdapter(memoryDb) };
});

import { createAuthConfig } from './auth.config';

describe('staff sign-up verification is an email code', () => {
  const env = { ...process.env };
  beforeAll(() => {
    process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-long-enough-123456';
    process.env.AUTH_BASE_URL = 'http://localhost:3999';
    delete process.env.DODO_PAYMENTS_API_KEY;
  });
  afterAll(() => {
    process.env = env;
  });

  const mail = {
    send: jest.fn().mockResolvedValue({}),
    sendVerificationEmail: jest.fn().mockResolvedValue({}),
    sendWelcomeEmail: jest.fn().mockResolvedValue({}),
  };
  const auth = () => createAuthConfig({} as never, mail as never);

  const otpFromMail = () => {
    const call = mail.send.mock.calls.find(
      ([m]: [{ subject: string }]) => m.subject === 'Verify Your Email',
    );
    expect(call).toBeDefined();
    return /\b(\d{6})\b/.exec((call![0] as { text: string }).text)![1];
  };

  it('sign-up emails a 6-digit code, not a link, and the code verifies the account', async () => {
    const a = auth();
    await a.api.signUpEmail({
      body: {
        email: 'owner@example.com',
        password: 'correct-horse-1',
        name: 'Owner',
      },
    });

    expect(mail.sendVerificationEmail).not.toHaveBeenCalled();
    const otp = otpFromMail();

    await a.api.verifyEmailOTP({
      body: { email: 'owner@example.com', otp },
    });
    const user = (memoryDb.user as Array<Record<string, unknown>>).find(
      (u) => u.email === 'owner@example.com',
    );
    expect(user?.emailVerified).toBe(true);
  });

  it('a verification link already emailed to a pending user still works', async () => {
    const a = auth();
    await a.api.signUpEmail({
      body: {
        email: 'old@example.com',
        password: 'correct-horse-1',
        name: 'Old',
      },
    });
    // Tokens issued by the old link flow are signed JWTs; mint one the same way.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createEmailVerificationToken } = require('better-auth/api');
    const token = await createEmailVerificationToken(
      process.env.BETTER_AUTH_SECRET,
      'old@example.com',
    );
    await a.api.verifyEmail({ query: { token } });
    const user = (memoryDb.user as Array<Record<string, unknown>>).find(
      (u) => u.email === 'old@example.com',
    );
    expect(user?.emailVerified).toBe(true);
  });
});
