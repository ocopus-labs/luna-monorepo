import {
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

// Mock the ESM-only better-auth dep before the guard is imported
jest.mock('better-auth/node', () => ({ fromNodeHeaders: jest.fn((h) => h) }));
// Mock the customer-auth barrel that CustomerAuthGuard imports CUSTOMER_AUTH_INSTANCE from
jest.mock('./customer-auth.module', () => ({
  CUSTOMER_AUTH_INSTANCE: Symbol('CUSTOMER_AUTH_INSTANCE'),
  CustomerAuthModule: class {},
}));

import { CheckoutAuthGuard } from './checkout-auth.guard';

// ---- stub helpers ----

function makeContext(
  params: Record<string, string>,
  reqExtra: Record<string, unknown> = {},
): ExecutionContext {
  const req = { params, ...reqExtra };
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

function makePrisma(restaurant: unknown) {
  return {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue(restaurant),
    },
  };
}

function makeCustomerAuthGuard(result: boolean | Error) {
  return {
    canActivate: jest.fn().mockImplementation(() => {
      if (result instanceof Error) return Promise.reject(result);
      return Promise.resolve(result);
    }),
  };
}

// ---- tests ----

describe('CheckoutAuthGuard', () => {
  it('returns true without touching customerAuth when authEnabled is false', async () => {
    const prisma = makePrisma({
      settings: { ordering: { onlineOrdering: { authEnabled: false } } },
    });
    const customerAuth = makeCustomerAuthGuard(true);
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const ctx = makeContext({ slug: 'my-restaurant' });
    const result = await guard.canActivate(ctx);

    expect(result).toBe(true);
    expect(customerAuth.canActivate).not.toHaveBeenCalled();
  });

  it('returns true without touching customerAuth when settings are missing (default off)', async () => {
    const prisma = makePrisma({ settings: null });
    const customerAuth = makeCustomerAuthGuard(true);
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const ctx = makeContext({ slug: 'my-restaurant' });
    const result = await guard.canActivate(ctx);

    expect(result).toBe(true);
    expect(customerAuth.canActivate).not.toHaveBeenCalled();
  });

  it('propagates CustomerAuthGuard rejection when authEnabled and no session', async () => {
    const prisma = makePrisma({
      settings: { ordering: { onlineOrdering: { authEnabled: true } } },
    });
    const err = new UnauthorizedException('Customer authentication required');
    const customerAuth = makeCustomerAuthGuard(err);
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const ctx = makeContext({ slug: 'my-restaurant' });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('allows checkout with an unverified phone when requirePhoneVerification is not set', async () => {
    const prisma = makePrisma({
      settings: { ordering: { onlineOrdering: { authEnabled: true } } },
    });
    const req: Record<string, unknown> = { params: { slug: 'my-restaurant' } };
    const customerAuth = {
      canActivate: jest.fn().mockImplementation((ctx: ExecutionContext) => {
        const r = ctx.switchToHttp().getRequest();
        r.endCustomer = { id: 'ec-1', phoneNumberVerified: false };
        return Promise.resolve(true);
      }),
    };
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const ctx = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('throws ForbiddenException with PHONE_VERIFICATION_REQUIRED when requirePhoneVerification is on and phoneNumberVerified is false', async () => {
    const prisma = makePrisma({
      settings: {
        ordering: {
          onlineOrdering: {
            authEnabled: true,
            requirePhoneVerification: true,
          },
        },
      },
    });
    // CustomerAuthGuard resolves (auth passes) but sets endCustomer on request
    const req: Record<string, unknown> = { params: { slug: 'my-restaurant' } };
    const customerAuth = {
      canActivate: jest.fn().mockImplementation((ctx: ExecutionContext) => {
        const r = ctx.switchToHttp().getRequest();
        r.endCustomer = { id: 'ec-1', phoneNumberVerified: false };
        return Promise.resolve(true);
      }),
    };
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const ctx = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      response: { code: 'PHONE_VERIFICATION_REQUIRED' },
    });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('returns true when authEnabled, session valid, and phoneNumberVerified is true', async () => {
    const prisma = makePrisma({
      settings: { ordering: { onlineOrdering: { authEnabled: true } } },
    });
    const req: Record<string, unknown> = { params: { slug: 'my-restaurant' } };
    const customerAuth = {
      canActivate: jest.fn().mockImplementation((ctx: ExecutionContext) => {
        const r = ctx.switchToHttp().getRequest();
        r.endCustomer = { id: 'ec-1', phoneNumberVerified: true };
        return Promise.resolve(true);
      }),
    };
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const ctx = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;

    const result = await guard.canActivate(ctx);
    expect(result).toBe(true);
  });

  it('throws NotFoundException when slug is missing', async () => {
    const prisma = makePrisma(null);
    const customerAuth = makeCustomerAuthGuard(true);
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const ctx = makeContext({});
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('throws NotFoundException when restaurant is not found', async () => {
    const prisma = makePrisma(null);
    const customerAuth = makeCustomerAuthGuard(true);
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const ctx = makeContext({ slug: 'nonexistent' });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
