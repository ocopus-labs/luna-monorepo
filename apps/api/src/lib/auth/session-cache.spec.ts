import {
  SessionCache,
  affectedUserId,
  createSessionCacheInvalidationExtension,
  sessionCacheKey,
  withSessionCache,
} from './session-cache';

const COOKIE = 'better-auth.session_token';

function headers(init: Record<string, string>): Headers {
  return new Headers(init);
}

function sessionFor(userId: string, expiresInMs = 60_000, now = 1_000_000) {
  return {
    session: {
      id: `s-${userId}`,
      userId,
      token: 't',
      expiresAt: new Date(now + expiresInMs),
    },
    user: { id: userId, email: `${userId}@x.test`, role: 'user' },
  };
}

describe('sessionCacheKey', () => {
  it('uses the session-token cookie, plain or __Secure-', () => {
    expect(
      sessionCacheKey(headers({ cookie: `a=1; ${COOKIE}=abc.sig; b=2` })),
    ).toBe(`${COOKIE}=abc.sig`);
    expect(sessionCacheKey(headers({ cookie: `__Secure-${COOKIE}=xyz` }))).toBe(
      `__Secure-${COOKIE}=xyz`,
    );
  });

  it('declines without a token cookie or with an Authorization header', () => {
    expect(sessionCacheKey(headers({ cookie: 'a=1' }))).toBeNull();
    expect(sessionCacheKey(headers({}))).toBeNull();
    expect(
      sessionCacheKey(
        headers({ cookie: `${COOKIE}=abc`, authorization: 'Bearer x' }),
      ),
    ).toBeNull();
    expect(sessionCacheKey(undefined)).toBeNull();
  });
});

describe('SessionCache', () => {
  let now: number;
  let cache: SessionCache;
  beforeEach(() => {
    now = 1_000_000;
    cache = new SessionCache(15_000, 3, () => now);
  });

  it('returns copies of a cached entry until the TTL', () => {
    cache.set('k', sessionFor('u1'), cache.currentEpoch());
    const a = cache.get('k')!;
    a.user.role = 'admin';
    expect(cache.get('k')!.user.role).toBe('user');
    now += 15_000;
    expect(cache.get('k')).toBeNull();
  });

  it('never serves a session past its own expiry', () => {
    cache.set('k', sessionFor('u1', 5_000), cache.currentEpoch());
    now += 5_000;
    expect(cache.get('k')).toBeNull();
  });

  it('drops one user, or everyone', () => {
    cache.set('a', sessionFor('u1'), cache.currentEpoch());
    cache.set('b', sessionFor('u2'), cache.currentEpoch());
    cache.invalidate('u1');
    expect(cache.get('a')).toBeNull();
    expect(cache.get('b')).not.toBeNull();
    cache.invalidate(null);
    expect(cache.get('b')).toBeNull();
  });

  it('does not cache a lookup that raced an invalidation', () => {
    const epoch = cache.currentEpoch();
    cache.invalidate('u9');
    cache.set('k', sessionFor('u1'), epoch);
    expect(cache.get('k')).toBeNull();
  });

  it('is bounded', () => {
    for (const k of ['a', 'b', 'c', 'd']) {
      cache.set(k, sessionFor(`u-${k}`), cache.currentEpoch());
    }
    expect(cache.size).toBe(3);
    expect(cache.get('a')).toBeNull();
    expect(cache.get('d')).not.toBeNull();
  });

  it('propagates local invalidations only', () => {
    const seen: (string | null)[] = [];
    cache.onInvalidate = (u) => seen.push(u);
    cache.invalidate('u1');
    cache.invalidate('u2', false);
    cache.invalidate(null);
    expect(seen).toEqual(['u1', null]);
  });

  it('is off with a zero TTL', () => {
    const off = new SessionCache(0);
    off.set('k', sessionFor('u1'), off.currentEpoch());
    expect(off.get('k')).toBeNull();
  });
});

describe('withSessionCache', () => {
  const now = Date.now();
  const result = sessionFor('u1', 60_000, now);
  let cache: SessionCache;
  let inner: jest.Mock;
  let getSession: (ctx: any) => Promise<any>;
  beforeEach(() => {
    cache = new SessionCache(15_000);
    inner = jest.fn().mockResolvedValue(result);
    getSession = withSessionCache(inner, cache);
  });

  const req = () => ({ headers: headers({ cookie: `${COOKIE}=tok` }) });

  it('looks a token up once within the TTL', async () => {
    await getSession(req());
    const second = await getSession(req());
    expect(inner).toHaveBeenCalledTimes(1);
    expect(second.user.id).toBe('u1');
  });

  it('looks it up again after the user is invalidated', async () => {
    await getSession(req());
    cache.invalidate('u1');
    await getSession(req());
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('does not cache a missing session', async () => {
    inner.mockResolvedValue(null);
    await getSession(req());
    await getSession(req());
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('passes non-plain calls straight through', async () => {
    const ctx = { ...req(), query: { disableCookieCache: true } };
    await getSession(ctx);
    await getSession(ctx);
    await getSession({ ...req(), returnHeaders: true });
    await getSession({ headers: headers({}) });
    expect(inner).toHaveBeenCalledTimes(4);
  });
});

describe('affectedUserId', () => {
  it('reads the user from the where, then from the written row', () => {
    expect(
      affectedUserId('Session', { where: { userId: 'u1' } }, { count: 2 }),
    ).toBe('u1');
    expect(
      affectedUserId('Session', { where: { id: 's1' } }, { userId: 'u2' }),
    ).toBe('u2');
    expect(
      affectedUserId('Session', { where: { token: 't' } }, { count: 1 }),
    ).toBeNull();
    expect(affectedUserId('User', { where: { id: 'u3' } }, {})).toBe('u3');
    expect(
      affectedUserId('User', { where: { email: 'e' } }, { id: 'u4' }),
    ).toBe('u4');
    expect(
      affectedUserId('User', { where: { banned: true } }, { count: 3 }),
    ).toBeNull();
  });
});

describe('createSessionCacheInvalidationExtension', () => {
  // Prisma.defineExtension returns the definition object for a plain object
  // argument; pull the handlers out of it.
  function handlers(cache: SessionCache) {
    const ext: any = createSessionCacheInvalidationExtension(cache, 0);
    const def =
      typeof ext === 'function' ? ext({ $extends: (d: any) => d }) : ext;
    return def.query as Record<
      string,
      { $allOperations: (p: any) => Promise<any> }
    >;
  }

  it('invalidates the user on a session delete, after the write', async () => {
    const cache = new SessionCache(15_000);
    const spy = jest.spyOn(cache, 'invalidate');
    const q = handlers(cache);
    const query = jest.fn().mockResolvedValue({ count: 1 });
    await q.session.$allOperations({
      model: 'Session',
      operation: 'deleteMany',
      args: { where: { userId: 'u1' } },
      query,
    });
    expect(query).toHaveBeenCalled();
    expect(spy).toHaveBeenCalledWith('u1');
  });

  it('invalidates everyone when the user is unknown', async () => {
    const cache = new SessionCache(15_000);
    const spy = jest.spyOn(cache, 'invalidate');
    const q = handlers(cache);
    await q.user.$allOperations({
      model: 'User',
      operation: 'updateMany',
      args: { where: { banned: true }, data: {} },
      query: jest.fn().mockResolvedValue({ count: 4 }),
    });
    expect(spy).toHaveBeenCalledWith(null);
  });

  it('leaves reads and creates alone', async () => {
    const cache = new SessionCache(15_000);
    const spy = jest.spyOn(cache, 'invalidate');
    const q = handlers(cache);
    for (const operation of ['findFirst', 'findUnique', 'create', 'count']) {
      await q.session.$allOperations({
        model: 'Session',
        operation,
        args: {},
        query: jest.fn().mockResolvedValue(null),
      });
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('invalidates everyone when the write throws, and rethrows', async () => {
    const cache = new SessionCache(15_000);
    const spy = jest.spyOn(cache, 'invalidate');
    const q = handlers(cache);
    await expect(
      q.session.$allOperations({
        model: 'Session',
        operation: 'delete',
        args: { where: { id: 's' } },
        query: jest.fn().mockRejectedValue(new Error('boom')),
      }),
    ).rejects.toThrow('boom');
    expect(spy).toHaveBeenCalledWith(null);
  });
});
