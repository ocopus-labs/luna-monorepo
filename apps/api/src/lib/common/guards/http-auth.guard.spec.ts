import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { HttpAuthGuard } from './http-auth.guard';

class GatewayLike {
  handleJoinDisplay(this: void) {}
}

function makeGuard(session: unknown) {
  const getSession = jest.fn().mockResolvedValue(session);
  const guard = new HttpAuthGuard(new Reflector(), {
    auth: { api: { getSession } },
  } as never);
  return { guard, getSession };
}

function context(type: 'http' | 'ws', target: Record<string, unknown>) {
  return {
    getType: () => type,
    getHandler: () => GatewayLike.prototype.handleJoinDisplay,
    getClass: () => GatewayLike,
    switchToHttp: () => ({ getRequest: () => target }),
    switchToWs: () => ({ getClient: () => target }),
  } as unknown as ExecutionContext;
}

describe('HttpAuthGuard', () => {
  it('steps aside for socket messages: no session lookup, anonymous allowed', async () => {
    // The anonymous order board's `join:display` used to be refused here with
    // WsException('UNAUTHORIZED') before the gateway ever saw it.
    const { guard, getSession } = makeGuard(null);
    const client = { handshake: { headers: {} } };

    await expect(guard.canActivate(context('ws', client))).resolves.toBe(true);
    expect(getSession).not.toHaveBeenCalled();
  });

  it('still refuses an HTTP request with no session', async () => {
    const { guard, getSession } = makeGuard(null);
    await expect(
      guard.canActivate(context('http', { headers: {} })),
    ).rejects.toThrow();
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  it('still attaches the user to an authenticated HTTP request', async () => {
    const user = { id: 'u-1' };
    const { guard } = makeGuard({ user, session: { id: 's-1' } });
    const req: Record<string, unknown> = { headers: {} };

    await expect(guard.canActivate(context('http', req))).resolves.toBe(true);
    expect(req.user).toBe(user);
  });
});
