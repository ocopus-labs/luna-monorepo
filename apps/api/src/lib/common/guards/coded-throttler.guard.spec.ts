import { HttpException, HttpStatus } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { WsException } from '@nestjs/websockets';
import { Throttle, type ThrottlerStorage } from '@nestjs/throttler';
import {
  resetLoopbackWarningForTests,
  setSocketTrustProxy,
} from '../utils/client-ip.util';
import {
  CodedThrottlerGuard,
  WS_THROTTLE_LIMITS,
  ipAndParamTracker,
  ipParamAndDeviceTracker,
} from './coded-throttler.guard';

/** The tiers `app.module.ts` configures. */
const THROTTLERS = [
  { name: 'short', ttl: 1000, limit: 15 },
  { name: 'medium', ttl: 10000, limit: 100 },
  { name: 'long', ttl: 60000, limit: 300 },
];

/** In-memory storage that counts hits per key and never expires them. */
function memoryStorage() {
  const hits = new Map<string, number>();
  const increment = jest.fn((key: string, ttl: number, limit: number) => {
    const totalHits = (hits.get(key) ?? 0) + 1;
    hits.set(key, totalHits);
    const isBlocked = totalHits > limit;
    return Promise.resolve({
      totalHits,
      timeToExpire: Math.ceil(ttl / 1000),
      isBlocked,
      timeToBlockExpire: isBlocked ? Math.ceil(ttl / 1000) : 0,
    });
  });
  return { increment, hits } as ThrottlerStorage & {
    increment: typeof increment;
    hits: Map<string, number>;
  };
}

class OrderGatewayLike {
  handleJoinBusiness(this: void) {}
}

class StrictGatewayLike {
  @Throttle({ short: { limit: 2, ttl: 1000 } })
  handleJoinBusiness(this: void) {}
}

class ControllerLike {
  create(this: void) {}
}

/** The public order board's route limits (display.controller). */
const perIpAndSlug = ipAndParamTracker('slug');
class BoardLike {
  @Throttle({
    short: { ttl: 2000, limit: 5, getTracker: perIpAndSlug },
    medium: { ttl: 60000, limit: 60, getTracker: perIpAndSlug },
  })
  queue(this: void) {}
}

/** The board route as shipped: IP + slug + the board's device id. */
const perBoard = ipParamAndDeviceTracker('slug', 'x-board-device');
class BoardDeviceLike {
  @Throttle({
    short: { ttl: 2000, limit: 5, getTracker: perBoard },
    medium: { ttl: 60000, limit: 60, getTracker: perBoard },
  })
  queue(this: void) {}
}

function deviceBoardContext(ip: string, slug: string, device?: string) {
  const req = {
    ip,
    headers: device === undefined ? {} : { 'x-board-device': device },
    params: { slug },
  };
  return {
    getType: () => 'http',
    getHandler: () => BoardDeviceLike.prototype.queue,
    getClass: () => BoardDeviceLike,
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({ setHeader: jest.fn(), header: jest.fn() }),
    }),
  } as unknown as ExecutionContext;
}

function boardContext(ip: string, slug: string) {
  const req = { ip, headers: {}, params: { slug } };
  return {
    getType: () => 'http',
    getHandler: () => BoardLike.prototype.queue,
    getClass: () => BoardLike,
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({ setHeader: jest.fn(), header: jest.fn() }),
    }),
  } as unknown as ExecutionContext;
}

async function makeGuard() {
  const storage = memoryStorage();
  const guard = new CodedThrottlerGuard(
    { throttlers: THROTTLERS },
    storage,
    new Reflector(),
  );
  await guard.onModuleInit();
  return { guard, storage };
}

function httpContext(req: Record<string, unknown>) {
  const res = { setHeader: jest.fn(), header: jest.fn() };
  const context = {
    getType: () => 'http',
    getHandler: () => ControllerLike.prototype.create,
    getClass: () => ControllerLike,
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ExecutionContext;
  return { context, res };
}

interface FakeSocket {
  id: string;
  handshake: { address?: string; headers: Record<string, string> };
}

function socket(
  id: string,
  address: string | undefined,
  headers: Record<string, string> = {},
): FakeSocket {
  return { id, handshake: { address, headers } };
}

function wsContext(
  client: FakeSocket,
  gateway: { prototype: { handleJoinBusiness: () => void } } = OrderGatewayLike,
  data: unknown = 'biz-1',
) {
  return {
    getType: () => 'ws',
    getHandler: () => gateway.prototype.handleJoinBusiness,
    getClass: () => gateway,
    switchToWs: () => ({ getClient: () => client, getData: () => data }),
    // What the stock ThrottlerGuard reads in a ws context: the socket and the
    // message payload.
    switchToHttp: () => ({ getRequest: () => client, getResponse: () => data }),
  } as unknown as ExecutionContext;
}

/** Calls `canActivate` `n` times and returns how many passed before a throw. */
async function passes(
  guard: CodedThrottlerGuard,
  context: ExecutionContext,
  n: number,
): Promise<number> {
  for (let i = 0; i < n; i++) {
    try {
      await guard.canActivate(context);
    } catch {
      return i;
    }
  }
  return n;
}

const tracker = (
  guard: CodedThrottlerGuard,
  req: unknown,
  context: ExecutionContext,
) =>
  (
    guard as unknown as {
      getTracker: (r: unknown, c: ExecutionContext) => Promise<string>;
    }
  ).getTracker(req, context);

beforeEach(() => resetLoopbackWarningForTests());
afterEach(() => {
  setSocketTrustProxy(undefined);
  delete process.env.TRUST_CF_CONNECTING_IP;
});

describe('CodedThrottlerGuard — HTTP (unchanged)', () => {
  it('tracks the resolved client IP', async () => {
    const { guard } = await makeGuard();
    const req = { ip: '::ffff:203.0.113.5', headers: {} };
    const { context } = httpContext(req);
    await expect(tracker(guard, req, context)).resolves.toBe('203.0.113.5');
  });

  it('prefers CF-Connecting-IP when it is trusted', async () => {
    process.env.TRUST_CF_CONNECTING_IP = 'true';
    const { guard } = await makeGuard();
    const req = {
      ip: '127.0.0.1',
      headers: { 'cf-connecting-ip': '198.51.100.20' },
    };
    const { context } = httpContext(req);
    await expect(tracker(guard, req, context)).resolves.toBe('198.51.100.20');
  });

  it('answers the 16th request in a second with 429, RATE_LIMITED and Retry-After', async () => {
    const { guard } = await makeGuard();
    const { context, res } = httpContext({ ip: '203.0.113.5', headers: {} });

    expect(await passes(guard, context, 15)).toBe(15);

    let thrown: unknown;
    await guard.canActivate(context).catch((e: unknown) => (thrown = e));
    expect(thrown).toBeInstanceOf(HttpException);
    const err = thrown as HttpException;
    expect(err.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(err.getResponse()).toEqual({
      code: 'RATE_LIMITED',
      message: 'Too many requests. Try again in 1s.',
      retryAfter: 1,
    });
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '1');
  });

  it('keeps separate buckets per client IP', async () => {
    const { guard } = await makeGuard();
    const a = httpContext({ ip: '203.0.113.5', headers: {} }).context;
    const b = httpContext({ ip: '203.0.113.6', headers: {} }).context;
    expect(await passes(guard, a, 16)).toBe(15);
    await expect(guard.canActivate(b)).resolves.toBe(true);
  });

  it('lets a request with no address at all through instead of pooling it under one key', async () => {
    const { guard, storage } = await makeGuard();
    const { context } = httpContext({ headers: {}, socket: {} });
    expect(await passes(guard, context, 50)).toBe(50);
    expect(storage.hits.size).toBe(0);
  });
});

describe('the public board limits: per client IP + slug', () => {
  it('ipAndParamTracker joins the resolved IP and the folded param', async () => {
    await expect(
      perIpAndSlug({
        ip: '::ffff:203.0.113.5',
        headers: {},
        params: { slug: 'Chai' },
      }),
    ).resolves.toBe('203.0.113.5|slug:chai');
    await expect(
      perIpAndSlug({ ip: '203.0.113.5', headers: {}, params: {} }),
    ).resolves.toBe('203.0.113.5|slug:-');
  });

  it('keeps 5 per 2 s for one board, with RATE_LIMITED', async () => {
    const { guard } = await makeGuard();
    const ctx = boardContext('203.0.113.5', 'chai');
    expect(await passes(guard, ctx, 5)).toBe(5);
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      response: { code: 'RATE_LIMITED' },
    });
  });

  it("two restaurants' boards behind one NAT address don't throttle each other", async () => {
    const { guard } = await makeGuard();
    const nat = '203.0.113.5';
    expect(await passes(guard, boardContext(nat, 'chai'), 6)).toBe(5);
    expect(await passes(guard, boardContext(nat, 'dosa'), 5)).toBe(5);
  });

  it('a case variant of the slug shares the bucket', async () => {
    const { guard } = await makeGuard();
    expect(await passes(guard, boardContext('203.0.113.5', 'chai'), 5)).toBe(5);
    await expect(
      guard.canActivate(boardContext('203.0.113.5', 'CHAI')),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('the global long tier stays per IP, the outer bound across slugs', async () => {
    const { guard, storage } = await makeGuard();
    await guard.canActivate(boardContext('203.0.113.5', 'chai'));
    await guard.canActivate(boardContext('203.0.113.5', 'dosa'));
    const keys = storage.increment.mock.calls.map((c) => c[0]);
    // short + medium per slug (2 × 2) plus one long key shared by both.
    expect(new Set(keys).size).toBe(5);
    expect(storage.hits.size).toBe(5);
  });
});

describe('the public board limits: per client IP + slug + board device', () => {
  const tv1 = '7f3c2a9e-41b0-4c5e-9d1a-2b6f8e0c4a11';
  const tv2 = '0d9e8c7b-6a5f-4e3d-8c2b-1a0f9e8d7c66';

  it('appends a well-formed device id and ignores a malformed one', async () => {
    const req = (device: unknown) => ({
      ip: '203.0.113.5',
      headers: { 'x-board-device': device },
      params: { slug: 'Chai' },
    });
    await expect(perBoard(req(tv1))).resolves.toBe(
      `203.0.113.5|slug:chai|device:${tv1}`,
    );
    for (const bad of [
      undefined,
      '',
      'short',
      'x'.repeat(65),
      'a b c d e f g h i j',
    ]) {
      await expect(perBoard(req(bad))).resolves.toBe('203.0.113.5|slug:chai');
    }
    await expect(perBoard(req([tv1, tv2]))).resolves.toBe(
      `203.0.113.5|slug:chai|device:${tv1}`,
    );
  });

  it("two TVs of one restaurant behind one NAT address don't throttle each other", async () => {
    const { guard } = await makeGuard();
    const nat = '203.0.113.5';
    expect(await passes(guard, deviceBoardContext(nat, 'chai', tv1), 6)).toBe(
      5,
    );
    expect(await passes(guard, deviceBoardContext(nat, 'chai', tv2), 5)).toBe(
      5,
    );
  });

  it('screens without an id share the IP + slug bucket', async () => {
    const { guard } = await makeGuard();
    const nat = '203.0.113.5';
    expect(await passes(guard, deviceBoardContext(nat, 'chai'), 3)).toBe(3);
    expect(
      await passes(guard, deviceBoardContext(nat, 'chai', 'bogus'), 3),
    ).toBe(2);
  });

  it('the global per-IP long tier still bounds every device id together', async () => {
    const { guard, storage } = await makeGuard();
    await guard.canActivate(deviceBoardContext('203.0.113.5', 'chai', tv1));
    await guard.canActivate(deviceBoardContext('203.0.113.5', 'chai', tv2));
    const keys = storage.increment.mock.calls.map((c) => c[0]);
    // short + medium per device (2 × 2) plus one long key shared by both.
    expect(new Set(keys).size).toBe(5);
  });
});

describe('CodedThrottlerGuard — WebSocket messages', () => {
  it('keys a socket on its handshake client IP', async () => {
    const { guard } = await makeGuard();
    const client = socket('s1', '::ffff:198.51.100.7');
    await expect(tracker(guard, client, wsContext(client))).resolves.toBe(
      'ws-ip:198.51.100.7',
    );
  });

  it('resolves X-Forwarded-For with the registered trust-proxy rules', async () => {
    const { guard } = await makeGuard();
    const headers = { 'x-forwarded-for': '6.6.6.6, 10.0.0.10' };

    const untrusted = socket('s1', '127.0.0.1', headers);
    // Nothing trusted: a loopback peer is unresolvable, so per socket.
    await expect(tracker(guard, untrusted, wsContext(untrusted))).resolves.toBe(
      'ws-socket:s1',
    );

    setSocketTrustProxy((_addr, i) => i < 1); // TRUST_PROXY=1
    const proxied = socket('s2', '127.0.0.1', headers);
    await expect(tracker(guard, proxied, wsContext(proxied))).resolves.toBe(
      'ws-ip:10.0.0.10',
    );
  });

  it('never falls back to a shared key when no IP can be resolved', async () => {
    const { guard } = await makeGuard();
    const a = socket('sock-a', '127.0.0.1');
    const b = socket('sock-b', undefined);
    const ta = await tracker(guard, a, wsContext(a));
    const tb = await tracker(guard, b, wsContext(b));
    expect(ta).toBe('ws-socket:sock-a');
    expect(tb).toBe('ws-socket:sock-b');
    expect([ta, tb]).not.toContain('unknown');
  });

  it('does not share one bucket across the platform (benchmark bug #1)', async () => {
    const { guard } = await makeGuard();
    // 40 sites, 4 screens each, all reconnecting in the same second.
    let joined = 0;
    for (let site = 0; site < 40; site++) {
      for (let screen = 0; screen < 4; screen++) {
        const client = socket(`s-${site}-${screen}`, `10.0.${site}.1`);
        if (await guard.canActivate(wsContext(client))) joined++;
      }
    }
    expect(joined).toBe(160);
  });

  it('gives sockets the WS limits, so a big site behind one NAT can reconnect at once', async () => {
    const { guard } = await makeGuard();
    const burst = WS_THROTTLE_LIMITS.short;
    expect(burst).toBeGreaterThan(THROTTLERS[0].limit);

    let joined = 0;
    for (let i = 0; i < burst; i++) {
      const client = socket(`s${i}`, '203.0.113.50');
      if (await guard.canActivate(wsContext(client))) joined++;
    }
    expect(joined).toBe(burst);
  });

  it('refuses over the limit with a WsException carrying RATE_LIMITED', async () => {
    const { guard } = await makeGuard();
    const client = socket('s1', '203.0.113.50');
    const context = wsContext(client);
    expect(await passes(guard, context, WS_THROTTLE_LIMITS.short)).toBe(
      WS_THROTTLE_LIMITS.short,
    );

    let thrown: unknown;
    await guard.canActivate(context).catch((e: unknown) => (thrown = e));
    expect(thrown).toBeInstanceOf(WsException);
    expect(thrown).not.toBeInstanceOf(HttpException);
    expect((thrown as WsException).getError()).toEqual({
      code: 'RATE_LIMITED',
      message: 'Too many requests. Try again in 1s.',
      retryAfter: 1,
    });
  });

  it('isolates one noisy address from everyone else', async () => {
    const { guard } = await makeGuard();
    const noisy = wsContext(socket('n', '203.0.113.50'));
    await passes(guard, noisy, WS_THROTTLE_LIMITS.short + 1);
    await expect(guard.canActivate(noisy)).rejects.toBeInstanceOf(WsException);
    await expect(
      guard.canActivate(wsContext(socket('q', '203.0.113.51'))),
    ).resolves.toBe(true);
  });

  it('lets an explicit @Throttle on the gateway win over the WS defaults', async () => {
    const { guard } = await makeGuard();
    const context = wsContext(socket('s1', '203.0.113.50'), StrictGatewayLike);
    expect(await passes(guard, context, 5)).toBe(2);
  });

  it('writes no rate-limit headers onto the message payload', async () => {
    const { guard } = await makeGuard();
    const payload: Record<string, unknown> = { businessId: 'biz-1' };
    await guard.canActivate(
      wsContext(socket('s1', '203.0.113.50'), OrderGatewayLike, payload),
    );
    expect(payload).toEqual({ businessId: 'biz-1' });
  });
});
