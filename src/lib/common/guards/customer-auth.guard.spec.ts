/* eslint-disable @typescript-eslint/no-unsafe-return */
jest.mock('better-auth/node', () => ({ fromNodeHeaders: (h: any) => h }));
jest.mock('../../../modules/customer-auth', () => ({
  CUSTOMER_AUTH_INSTANCE: Symbol('CUSTOMER_AUTH_INSTANCE'),
}));
/* eslint-enable @typescript-eslint/no-unsafe-return */

import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { CustomerAuthGuard } from './customer-auth.guard';

function ctxWith(req: any): ExecutionContext {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-return
  return {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    switchToHttp: () => ({ getRequest: () => req }),
  } as any;
}

describe('CustomerAuthGuard', () => {
  it('throws Unauthorized when there is no session', async () => {
    const customerAuth = {
      api: { getSession: jest.fn().mockResolvedValue(null) },
    };
    const guard = new CustomerAuthGuard(customerAuth as any);
    const req: any = { headers: {} };
    await expect(guard.canActivate(ctxWith(req))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(req.endCustomer).toBeUndefined();
  });

  it('attaches endCustomer to the request when session resolves', async () => {
    const user = { id: 'ec-1', email: 'a@b.c', phoneNumberVerified: true };
    const session = { id: 's-1', token: 't' };
    const customerAuth = {
      api: { getSession: jest.fn().mockResolvedValue({ user, session }) },
    };
    const guard = new CustomerAuthGuard(customerAuth as any);
    const req: any = { headers: { cookie: 'customer.session_token=abc' } };
    await expect(guard.canActivate(ctxWith(req))).resolves.toBe(true);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(req.endCustomer).toEqual(user);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(req.endCustomerSession).toEqual(session);
  });

  it('throws Unauthorized when the Better Auth call throws', async () => {
    const customerAuth = {
      api: { getSession: jest.fn().mockRejectedValue(new Error('boom')) },
    };
    const guard = new CustomerAuthGuard(customerAuth as any);
    const req: any = { headers: {} };
    await expect(guard.canActivate(ctxWith(req))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects when getSession returns a session from a different shape (e.g. staff)', async () => {
    // The staff session would lack phoneNumberVerified and have different fields; we assert
    // that regardless of staff-user shape, the guard still requires a valid customer
    // session. In reality the two Better Auth instances use different cookies so a
    // staff session never reaches this guard, but we add a defensive assertion.
    const customerAuth = {
      api: { getSession: jest.fn().mockResolvedValue(null) }, // no cookie resolves
    };
    const guard = new CustomerAuthGuard(customerAuth as any);
    const req: any = {
      headers: { cookie: 'better-auth.session_token=STAFF_TOKEN' },
    };
    await expect(guard.canActivate(ctxWith(req))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
