// Stub required env vars before any module imports
process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test';
process.env.BETTER_AUTH_SECRET ??= 'test-better-auth-secret-at-least-32-chars!';
process.env.AUTH_BASE_URL ??= 'http://localhost:3000';
process.env.CUSTOMER_AUTH_SECRET ??=
  'test-secret-at-least-32-characters-long!!';
process.env.CUSTOMER_AUTH_BASE_URL ??= 'http://localhost:3000';
process.env.SMS_SENDER ??= 'console';

// Mock all ESM-only packages to avoid Jest CJS parse errors.
// Jest hoists jest.mock() calls above imports automatically.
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
  emailOTP: jest.fn(() => ({})),
  admin: jest.fn(() => ({})),
  openAPI: jest.fn(() => ({})),
  twoFactor: jest.fn(() => ({})),
}));
jest.mock('better-auth/node', () => ({
  toNodeHandler: jest.fn(() => jest.fn()),
  fromNodeHeaders: jest.fn(),
}));
jest.mock('@dodopayments/better-auth', () => ({
  dodopayments: jest.fn(() => ({})),
  checkout: jest.fn(() => ({})),
  portal: jest.fn(() => ({})),
  webhooks: jest.fn(() => ({})),
  usage: jest.fn(() => ({})),
}));
jest.mock('dodopayments', () => ({
  default: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  NestJSBetterAuthModule: {
    forRootAsync: jest.fn(() => ({ module: class {} })),
  },
  AuthService: jest.fn(),
  AuthGuard: jest.fn(),
  // Decorator factories: `@AllowAnonymous()` must return a decorator (a bare
  // jest.fn() returns undefined, and TypeScript's decorate then throws
  // "decorator is not a function" at import).
  AllowAnonymous: jest.fn(() => () => undefined),
  OptionalAuth: jest.fn(() => () => undefined),
  Session: jest.fn(() => () => undefined),
  Roles: jest.fn(() => () => undefined),
  Hook: jest.fn(() => () => undefined),
  BeforeHook: jest.fn(() => () => undefined),
  AfterHook: jest.fn(() => () => undefined),
  toNodeHandler: jest.fn(() => jest.fn()),
}));
// Mock PrismaService to avoid needing a real DB connection during tests.
// jest.requireActual retrieves the real @nestjs/common for the decorator.
jest.mock('../src/modules/prisma/prisma.service', () => {
  const nestCommon =
    jest.requireActual<typeof import('@nestjs/common')>('@nestjs/common');
  const { Injectable } = nestCommon;
  @Injectable()
  class MockPrismaService {
    async onModuleInit() {}
    async onModuleDestroy() {}
  }
  return { PrismaService: MockPrismaService };
});

import { Test, TestingModule } from '@nestjs/testing';
import {
  CustomerAuthModule,
  CUSTOMER_AUTH_INSTANCE,
} from '../src/modules/customer-auth';

// NOTE: Lighter compile-only path chosen because:
//   1. better-auth/* packages are ESM-only — incompatible with Jest's CJS transform
//      without vm-module experimental flags not set in jest-e2e.json.
//   2. Full AppModule bootstrap requires a live PostgreSQL connection.
// We compile only CustomerAuthModule with mocked better-auth + Prisma to verify:
//   a. DI graph resolves without error.
//   b. CUSTOMER_AUTH_INSTANCE is provided and has the Better Auth shape.
// The Express-level mount in main.ts is verified by manual smoke tests at deploy time.

describe('Customer Auth mount (e2e)', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [CustomerAuthModule],
    }).compile();
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('CUSTOMER_AUTH_INSTANCE resolves to a truthy Better Auth object', () => {
    expect(moduleRef.get(CUSTOMER_AUTH_INSTANCE)).toBeTruthy();
  });

  it('CUSTOMER_AUTH_INSTANCE has a handler property (Better Auth shape)', () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(typeof moduleRef.get(CUSTOMER_AUTH_INSTANCE).handler).toBe(
      'function',
    );
  });

  it('CustomerAuthModule exports CUSTOMER_AUTH_INSTANCE symbol', () => {
    // Confirms the barrel export works and the symbol description is correct
    expect(CUSTOMER_AUTH_INSTANCE.toString()).toContain(
      'CUSTOMER_AUTH_INSTANCE',
    );
  });
});
