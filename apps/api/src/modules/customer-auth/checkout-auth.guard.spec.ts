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

import { END_CUSTOMER_NOTICE_VERSION } from '@ocopus/domain';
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

const ACCEPTED = {
  ageConfirmedAt: new Date('2026-10-17T00:00:00Z'),
  noticeVersion: END_CUSTOMER_NOTICE_VERSION,
};

function makePrisma(restaurant: unknown, holder: unknown = ACCEPTED) {
  return {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue(restaurant),
    },
    endCustomer: {
      findUnique: jest.fn().mockResolvedValue(holder),
    },
  };
}

function signedIn(endCustomer: Record<string, unknown>) {
  return {
    canActivate: jest.fn().mockImplementation((ctx: ExecutionContext) => {
      ctx.switchToHttp().getRequest().endCustomer = endCustomer;
      return Promise.resolve(true);
    }),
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
  it('lets a guest without a session through when authEnabled is false', async () => {
    const prisma = makePrisma({
      settings: { ordering: { onlineOrdering: { authEnabled: false } } },
    });
    const customerAuth = makeCustomerAuthGuard(
      new UnauthorizedException('Customer authentication required'),
    );
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const req: Record<string, unknown> = { params: { slug: 'my-restaurant' } };
    const ctx = makeContext({ slug: 'my-restaurant' }, req);
    const result = await guard.canActivate(ctx);

    expect(result).toBe(true);
    const seen = ctx.switchToHttp().getRequest<Record<string, unknown>>();
    expect(seen.endCustomer).toBeUndefined();
    expect(seen.endCustomerOptional).toBeUndefined();
    expect(prisma.endCustomer.findUnique).not.toHaveBeenCalled();
  });

  it('lets a guest without a session through when settings are missing (default off)', async () => {
    const prisma = makePrisma({ settings: null });
    const customerAuth = makeCustomerAuthGuard(
      new UnauthorizedException('Customer authentication required'),
    );
    const guard = new CheckoutAuthGuard(prisma as any, customerAuth as any);

    const ctx = makeContext({ slug: 'my-restaurant' });
    const result = await guard.canActivate(ctx);

    expect(result).toBe(true);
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

  describe('notice and age declaration (compliance PR-5)', () => {
    const settings = { ordering: { onlineOrdering: { authEnabled: true } } };
    const ctxFor = () => makeContext({ slug: 'my-restaurant' });

    it('refuses a signed-in checkout before the 18+ declaration', async () => {
      const prisma = makePrisma(
        { settings },
        { ageConfirmedAt: null, noticeVersion: null },
      );
      const guard = new CheckoutAuthGuard(
        prisma as any,
        signedIn({ id: 'ec-1', phoneNumberVerified: true }) as any,
      );
      await expect(guard.canActivate(ctxFor())).rejects.toMatchObject({
        response: { code: 'AGE_CONFIRMATION_REQUIRED' },
      });
      expect(prisma.endCustomer.findUnique).toHaveBeenCalledWith({
        where: { id: 'ec-1' },
        select: { ageConfirmedAt: true, noticeVersion: true },
      });
    });

    it('asks again when the accepted notice version is old', async () => {
      const prisma = makePrisma(
        { settings },
        { ageConfirmedAt: new Date(), noticeVersion: '0.9' },
      );
      const guard = new CheckoutAuthGuard(
        prisma as any,
        signedIn({ id: 'ec-1' }) as any,
      );
      await expect(guard.canActivate(ctxFor())).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('lets an accepted adult through', async () => {
      const guard = new CheckoutAuthGuard(
        makePrisma({ settings }) as any,
        signedIn({ id: 'ec-1' }) as any,
      );
      await expect(guard.canActivate(ctxFor())).resolves.toBe(true);
    });

    it('does not ask guests when the store has no sign-in', async () => {
      const prisma = makePrisma(
        { settings: { ordering: { onlineOrdering: { authEnabled: false } } } },
        null,
      );
      const guard = new CheckoutAuthGuard(
        prisma as any,
        makeCustomerAuthGuard(true) as any,
      );
      await expect(guard.canActivate(ctxFor())).resolves.toBe(true);
      expect(prisma.endCustomer.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('sign-in at checkout off, a session present (CX4)', () => {
    const off = { ordering: { onlineOrdering: { authEnabled: false } } };
    const reqOf = (ctx: ExecutionContext) =>
      ctx.switchToHttp().getRequest<Record<string, unknown>>();
    const verified = {
      id: 'ec-1',
      phoneNumber: '+919800000001',
      phoneNumberVerified: true,
    };

    it('attaches an accepted holder with a verified phone and marks the session optional', async () => {
      const prisma = makePrisma({ settings: off });
      const guard = new CheckoutAuthGuard(
        prisma as any,
        signedIn(verified) as any,
      );
      const ctx = makeContext({ slug: 'my-restaurant' });
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(reqOf(ctx).endCustomer).toEqual(verified);
      expect(reqOf(ctx).endCustomerOptional).toBe(true);
      expect(reqOf(ctx).checkoutSignIn).toBe('optional');
    });

    it('QA-6: a Google-only account (no phone) is attached: its order joins the account', async () => {
      const prisma = makePrisma({ settings: off });
      const guard = new CheckoutAuthGuard(
        prisma as any,
        signedIn({ id: 'ec-1', phoneNumber: null }) as any,
      );
      const ctx = makeContext({ slug: 'my-restaurant' });
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      // Attached for the account id; the checkout decides what it may link
      // (checkoutIdentity: a typed phone never links the guest record).
      expect(reqOf(ctx).endCustomer).toMatchObject({ id: 'ec-1' });
      expect(reqOf(ctx).endCustomerOptional).toBe(true);
      expect(reqOf(ctx).checkoutSignIn).toBe('optional');
      expect(prisma.endCustomer.findUnique).toHaveBeenCalled();
    });

    it('QA-6: an unverified phone is attached too', async () => {
      const prisma = makePrisma({ settings: off });
      const guard = new CheckoutAuthGuard(
        prisma as any,
        signedIn({ ...verified, phoneNumberVerified: false }) as any,
      );
      const ctx = makeContext({ slug: 'my-restaurant' });
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(reqOf(ctx).endCustomer).toMatchObject({ id: verified.id });
      expect(reqOf(ctx).endCustomerOptional).toBe(true);
    });

    it('never asks for a verified phone or refuses, even when the store would with sign-in on', async () => {
      const prisma = makePrisma({
        settings: {
          ordering: {
            onlineOrdering: {
              authEnabled: false,
              requirePhoneVerification: true,
            },
          },
        },
      });
      const guard = new CheckoutAuthGuard(
        prisma as any,
        signedIn({ id: 'ec-1', phoneNumber: null }) as any,
      );
      const ctx = makeContext({ slug: 'my-restaurant' });
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
    });

    it('orders as a guest when the holder has not accepted the notice (no 403)', async () => {
      const prisma = makePrisma(
        { settings: off },
        { ageConfirmedAt: null, noticeVersion: null },
      );
      const guard = new CheckoutAuthGuard(
        prisma as any,
        signedIn(verified) as any,
      );
      const ctx = makeContext({ slug: 'my-restaurant' });
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(reqOf(ctx).endCustomer).toBeUndefined();
      expect(reqOf(ctx).endCustomerSession).toBeUndefined();
      expect(reqOf(ctx).endCustomerOptional).toBeUndefined();
    });

    it('orders as a guest when the session lookup fails, leaving no session behind', async () => {
      const prisma = makePrisma({ settings: off });
      const guard = new CheckoutAuthGuard(
        prisma as any,
        makeCustomerAuthGuard(new Error('auth store down')) as any,
      );
      const ctx = makeContext(
        { slug: 'my-restaurant' },
        { endCustomerSession: { id: 's-stale' } },
      );
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(reqOf(ctx).endCustomer).toBeUndefined();
      expect(reqOf(ctx).endCustomerSession).toBeUndefined();
    });

    it('orders as a guest when the holder lookup fails', async () => {
      const prisma = makePrisma({ settings: off });
      prisma.endCustomer.findUnique.mockRejectedValue(new Error('db'));
      const guard = new CheckoutAuthGuard(
        prisma as any,
        signedIn(verified) as any,
      );
      const ctx = makeContext({ slug: 'my-restaurant' });
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(reqOf(ctx).endCustomer).toBeUndefined();
    });

    it('only the order-placing route reads the session: payment calls skip it entirely', async () => {
      const prisma = makePrisma({ settings: off });
      const customerAuth = signedIn(verified);
      const reflector = {
        getAllAndOverride: jest.fn().mockReturnValue(undefined),
      };
      const guard = new CheckoutAuthGuard(
        prisma as any,
        customerAuth as any,
        reflector as any,
      );
      const ctx = {
        ...makeContext({ slug: 'my-restaurant' }),
        getHandler: () => function createRazorpayOrder() {},
        getClass: () => class OnlineOrderController {},
      } as unknown as ExecutionContext;
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(customerAuth.canActivate).not.toHaveBeenCalled();
      expect(prisma.endCustomer.findUnique).not.toHaveBeenCalled();
      expect(reqOf(ctx).checkoutSignIn).toBe('optional');

      reflector.getAllAndOverride.mockReturnValue(true);
      const ctx2 = {
        ...makeContext({ slug: 'my-restaurant' }),
        getHandler: () => function checkout() {},
        getClass: () => class OnlineOrderController {},
      } as unknown as ExecutionContext;
      await expect(guard.canActivate(ctx2)).resolves.toBe(true);
      expect(customerAuth.canActivate).toHaveBeenCalledTimes(1);
      expect(reqOf(ctx2).endCustomerOptional).toBe(true);
    });

    it('with sign-in on, the session is required and never marked optional', async () => {
      const prisma = makePrisma({
        settings: { ordering: { onlineOrdering: { authEnabled: true } } },
      });
      const guard = new CheckoutAuthGuard(
        prisma as any,
        signedIn({ id: 'ec-1' }) as any,
      );
      const ctx = makeContext({ slug: 'my-restaurant' });
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(reqOf(ctx).endCustomer).toEqual({ id: 'ec-1' });
      expect(reqOf(ctx).endCustomerOptional).toBeUndefined();
      expect(reqOf(ctx).checkoutSignIn).toBe('required');
    });
  });
});
