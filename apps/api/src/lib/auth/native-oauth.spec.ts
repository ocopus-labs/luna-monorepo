import { createHash, randomBytes } from 'crypto';
import { NATIVE_OAUTH_LIMITS } from '@ocopus/domain';
import {
  createWindowLimiter,
  issueCode,
  nativeCallbackAllowList,
  nativeOAuth,
  readFlow,
  redeemCode,
  s256,
  startFlow,
  takeFlow,
  type NativeOAuthStore,
} from './native-oauth';

/** Better Auth's verification table, in memory: consume deletes, expiry hides. */
function memoryStore(clock: () => number) {
  const rows = new Map<string, { value: string; expiresAt: Date }>();
  const store: NativeOAuthStore = {
    async create(identifier, value, expiresAt) {
      rows.set(identifier, { value, expiresAt });
    },
    async find(identifier) {
      return rows.get(identifier) ?? null;
    },
    async consume(identifier) {
      const row = rows.get(identifier) ?? null;
      rows.delete(identifier);
      if (!row || row.expiresAt.getTime() < clock()) return null;
      return row;
    },
  };
  return { store, rows };
}

const DEVICE = 'device:3f0c5d8e-8a4b-4c1e-9a77-1d2e3f4a5b6c';
const OTHER = 'device:9a0c5d8e-8a4b-4c1e-9a77-1d2e3f4a5b6c';
const allowed = {
  schemes: ['ocopus', 'com.ocopuslabs.luna'],
  hosts: ['app.example.in'],
};
const verifier = randomBytes(32).toString('base64url');
const challenge = s256(verifier);

async function flowFor(store: NativeOAuthStore, now: number, binding = DEVICE) {
  const started = await startFlow(
    store,
    {
      binding,
      provider: 'google',
      codeChallenge: challenge,
      redirectUri: 'com.ocopuslabs.luna://auth/callback',
    },
    allowed,
    now,
  );
  if (!started.ok) throw new Error('start failed');
  const flow = await takeFlow(store, started.flowId, now);
  if (!flow) throw new Error('no flow');
  return { flowId: started.flowId, flow };
}

async function codeFor(store: NativeOAuthStore, now: number, binding = DEVICE) {
  const { flowId, flow } = await flowFor(store, now, binding);
  const issued = await issueCode(
    store,
    flowId,
    flow,
    { userId: 'user-1', createdAt: new Date(now + 5_000) },
    now + 6_000,
  );
  if (issued.ok === false) throw new Error(issued.reason);
  return issued.code;
}

describe('native OAuth: start', () => {
  it('stores a flow for an allowed callback and refuses others', async () => {
    const now = Date.now();
    const { store, rows } = memoryStore(() => now);
    const ok = await startFlow(
      store,
      {
        binding: DEVICE,
        provider: 'google',
        codeChallenge: challenge,
        redirectUri: 'https://app.example.in/auth/callback',
      },
      allowed,
      now,
    );
    expect(ok.ok).toBe(true);
    expect(rows.size).toBe(1);
    const [[, row]] = [...rows];
    expect(row.expiresAt.getTime()).toBe(
      now + NATIVE_OAUTH_LIMITS.flowTtlSeconds * 1000,
    );
    expect(JSON.parse(row.value)).toMatchObject({ binding: DEVICE, challenge });

    const bad = await startFlow(
      store,
      {
        binding: DEVICE,
        provider: 'google',
        codeChallenge: challenge,
        redirectUri: 'evil://auth/callback',
      },
      allowed,
      now,
    );
    expect(bad).toEqual({ ok: false, code: 'NATIVE_SIGN_IN_REDIRECT_INVALID' });
  });

  it('reads a flow without using it, then takes it once', async () => {
    const now = Date.now();
    const { store } = memoryStore(() => now);
    const started = await startFlow(
      store,
      {
        binding: DEVICE,
        provider: 'google',
        codeChallenge: challenge,
        redirectUri: 'ocopus://auth/callback',
      },
      allowed,
      now,
    );
    if (!started.ok) throw new Error();
    expect(await readFlow(store, started.flowId, now)).not.toBeNull();
    expect(await readFlow(store, started.flowId, now)).not.toBeNull();
    expect(await takeFlow(store, started.flowId, now)).not.toBeNull();
    expect(await takeFlow(store, started.flowId, now)).toBeNull();
    expect(await readFlow(store, 'not a flow id!', now)).toBeNull();
  });

  it('expires the flow after its TTL', async () => {
    const now = Date.now();
    const later = now + NATIVE_OAUTH_LIMITS.flowTtlSeconds * 1000 + 1;
    const { store } = memoryStore(() => later);
    const started = await startFlow(
      store,
      {
        binding: DEVICE,
        provider: 'google',
        codeChallenge: challenge,
        redirectUri: 'ocopus://auth/callback',
      },
      allowed,
      now,
    );
    if (!started.ok) throw new Error();
    expect(await readFlow(store, started.flowId, later)).toBeNull();
    expect(await takeFlow(store, started.flowId, later)).toBeNull();
  });
});

describe('native OAuth: issuing the code', () => {
  it('refuses a session older than the flow (a browser already signed in to the web)', async () => {
    const now = Date.now();
    const { store } = memoryStore(() => now);
    const { flowId, flow } = await flowFor(store, now);
    expect(
      await issueCode(
        store,
        flowId,
        flow,
        { userId: 'u', createdAt: new Date(now - 60_000) },
        now,
      ),
    ).toEqual({ ok: false, reason: 'stale_session' });
  });

  it('refuses a support (impersonation) session', async () => {
    const now = Date.now();
    const { store } = memoryStore(() => now);
    const { flowId, flow } = await flowFor(store, now);
    expect(
      await issueCode(
        store,
        flowId,
        flow,
        { userId: 'u', createdAt: new Date(now + 1), impersonatedBy: 'admin' },
        now,
      ),
    ).toEqual({ ok: false, reason: 'support_session' });
  });

  it('stores only the hash of a 256-bit code, for 60 seconds', async () => {
    const now = Date.now();
    const { store, rows } = memoryStore(() => now);
    const code = await codeFor(store, now);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const ids = [...rows.keys()];
    expect(ids.some((id) => id.includes(code))).toBe(false);
    const hashed = `native-oauth-code:${createHash('sha256').update(code).digest('hex')}`;
    expect(rows.get(hashed)?.expiresAt.getTime()).toBe(
      now + 6_000 + NATIVE_OAUTH_LIMITS.codeTtlSeconds * 1000,
    );
    expect(NATIVE_OAUTH_LIMITS.codeTtlSeconds).toBeLessThanOrEqual(60);
  });
});

describe('native OAuth: exchange', () => {
  it('signs in the device that started the flow, with its verifier', async () => {
    const now = Date.now();
    const { store } = memoryStore(() => now);
    const code = await codeFor(store, now);
    const result = await redeemCode(
      store,
      { code, codeVerifier: verifier, binding: DEVICE },
      now + 7_000,
    );
    expect(result).toMatchObject({ ok: true, userId: 'user-1' });
  });

  it('is single use: a replay finds nothing', async () => {
    const now = Date.now();
    const { store } = memoryStore(() => now);
    const code = await codeFor(store, now);
    expect(
      (
        await redeemCode(
          store,
          { code, codeVerifier: verifier, binding: DEVICE },
          now,
        )
      ).ok,
    ).toBe(true);
    expect(
      await redeemCode(
        store,
        { code, codeVerifier: verifier, binding: DEVICE },
        now,
      ),
    ).toEqual({
      ok: false,
      reason: 'unknown',
    });
  });

  it('expires after 60 seconds', async () => {
    const now = Date.now();
    const late = now + 6_000 + NATIVE_OAUTH_LIMITS.codeTtlSeconds * 1000 + 1;
    let clock = now;
    const { store } = memoryStore(() => clock);
    const code = await codeFor(store, now);
    clock = late;
    const result = await redeemCode(
      store,
      { code, codeVerifier: verifier, binding: DEVICE },
      late,
    );
    expect(result.ok).toBe(false);
  });

  it('is bound to the device: another device burns the code', async () => {
    const now = Date.now();
    const { store } = memoryStore(() => now);
    const code = await codeFor(store, now);
    expect(
      await redeemCode(
        store,
        { code, codeVerifier: verifier, binding: OTHER },
        now,
      ),
    ).toEqual({
      ok: false,
      reason: 'device',
      userId: 'user-1',
    });
    // Burnt: the right device can't use it afterwards either.
    expect(
      (
        await redeemCode(
          store,
          { code, codeVerifier: verifier, binding: DEVICE },
          now,
        )
      ).ok,
    ).toBe(false);
  });

  it('binds an enrolling phone by its key', async () => {
    const now = Date.now();
    const { store } = memoryStore(() => now);
    const code = await codeFor(store, now, 'enroll:KEY-A');
    expect(
      (
        await redeemCode(
          store,
          { code, codeVerifier: verifier, binding: 'enroll:KEY-B' },
          now,
        )
      ).ok,
    ).toBe(false);
    const again = await codeFor(store, now, 'enroll:KEY-A');
    expect(
      (
        await redeemCode(
          store,
          { code: again, codeVerifier: verifier, binding: 'enroll:KEY-A' },
          now,
        )
      ).ok,
    ).toBe(true);
  });

  it('needs the PKCE verifier: a wrong or malformed one burns the code', async () => {
    const now = Date.now();
    const { store } = memoryStore(() => now);
    const code = await codeFor(store, now);
    const wrong = randomBytes(32).toString('base64url');
    expect(
      await redeemCode(
        store,
        { code, codeVerifier: wrong, binding: DEVICE },
        now,
      ),
    ).toMatchObject({
      ok: false,
      reason: 'verifier',
    });
    expect(
      (
        await redeemCode(
          store,
          { code, codeVerifier: verifier, binding: DEVICE },
          now,
        )
      ).ok,
    ).toBe(false);
    const code2 = await codeFor(store, now);
    expect(
      await redeemCode(
        store,
        { code: code2, codeVerifier: 'short', binding: DEVICE },
        now,
      ),
    ).toMatchObject({ ok: false, reason: 'verifier' });
  });

  it('refuses a malformed code without touching the store', async () => {
    const now = Date.now();
    const { store } = memoryStore(() => now);
    const consume = jest.spyOn(store, 'consume');
    for (const code of [
      '',
      'x',
      42,
      null,
      'a'.repeat(44),
      'bad code with spaces and 43 chars long!!',
    ]) {
      expect(
        await redeemCode(
          store,
          { code, codeVerifier: verifier, binding: DEVICE },
          now,
        ),
      ).toEqual({
        ok: false,
        reason: 'malformed',
      });
    }
    expect(consume).not.toHaveBeenCalled();
  });
});

describe('native OAuth: rate limit', () => {
  it('allows the per-device budget per minute, then refuses until the window resets', () => {
    const limiter = createWindowLimiter(
      NATIVE_OAUTH_LIMITS.exchangesPerMinute,
      60_000,
    );
    const t = 1_000_000;
    for (let i = 0; i < NATIVE_OAUTH_LIMITS.exchangesPerMinute; i++) {
      expect(limiter.take(DEVICE, t + i)).toBe(true);
    }
    expect(limiter.take(DEVICE, t + 100)).toBe(false);
    // Another device has its own budget.
    expect(limiter.take(OTHER, t + 100)).toBe(true);
    expect(limiter.take(DEVICE, t + 60_001)).toBe(true);
  });

  it('declares a Better Auth rate-limit rule for the native routes', () => {
    const plugin = nativeOAuth();
    const rule = plugin.rateLimit[0];
    expect(rule.pathMatcher('/native/oauth/exchange')).toBe(true);
    expect(rule.pathMatcher('/native/oauth/start')).toBe(true);
    expect(rule.pathMatcher('/sign-in/email')).toBe(false);
    expect(rule.max).toBeLessThanOrEqual(20);
    expect(Object.keys(plugin.endpoints).sort()).toEqual([
      'nativeOAuthBegin',
      'nativeOAuthExchange',
      'nativeOAuthFinish',
      'nativeOAuthStart',
    ]);
  });
});

describe('nativeCallbackAllowList', () => {
  const saved = process.env.FRONTEND_URL;
  afterEach(() => {
    process.env.FRONTEND_URL = saved;
  });

  it('defaults to the app schemes and adds https web hosts and NATIVE_APP_LINK_HOSTS', () => {
    process.env.FRONTEND_URL = 'https://app.luna.test,http://localhost:5173';
    const list = nativeCallbackAllowList({
      NATIVE_APP_LINK_HOSTS: 'links.luna.test',
    });
    expect(list.schemes).toEqual(
      expect.arrayContaining(['ocopus', 'com.ocopuslabs.luna']),
    );
    expect([...list.hosts].sort()).toEqual([
      'app.luna.test',
      'links.luna.test',
    ]);
  });

  it('NATIVE_AUTH_SCHEMES replaces the default schemes', () => {
    expect(
      nativeCallbackAllowList({ NATIVE_AUTH_SCHEMES: 'in.example.app' })
        .schemes,
    ).toEqual(['in.example.app']);
  });
});
