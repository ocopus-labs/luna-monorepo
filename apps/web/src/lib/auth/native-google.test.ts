import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: false, version: 'test' }));
vi.mock('$lib/session/staff', () => ({ browserStaffAuth: vi.fn() }));
vi.mock('$lib/session/transport', () => ({ usesBearer: () => false }));
const { createNativeSignIn, NativeSignInError, RETURN_GRACE_MS } = await import('./native-google');

const user = { id: 'u1', email: 'a@b.c', name: 'A', emailVerified: true };

function shell() {
  let resume: (() => void) | null = null;
  const s = {
    redirectUri: vi.fn(async () => 'com.ocopuslabs.luna://auth/callback'),
    openBrowser: vi.fn(async () => {}),
    onNextResume: vi.fn(async (fn: () => void) => {
      resume = fn;
      return () => {
        resume = null;
      };
    }),
    start: vi.fn(async () => ({ url: 'https://api.test/api/auth/native/oauth/begin?flow=f' })),
    exchange: vi.fn(async () => ({ user })),
    pkce: vi.fn(async () => ({ verifier: 'v'.repeat(43), challenge: 'c'.repeat(43) })),
    resume: () => resume?.(),
  };
  return s;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('native Google sign-in (TAURI-07)', () => {
  afterEach(() => vi.useRealTimers());

  it('starts with the PKCE challenge and the install’s callback, then exchanges code + verifier', async () => {
    const s = shell();
    const flow = createNativeSignIn(s);
    const done = flow.begin();
    await tick();
    expect(s.start).toHaveBeenCalledWith({
      provider: 'google',
      codeChallenge: 'c'.repeat(43),
      redirectUri: 'com.ocopuslabs.luna://auth/callback',
    });
    expect(s.openBrowser).toHaveBeenCalledWith(
      'https://api.test/api/auth/native/oauth/begin?flow=f',
    );
    expect(await flow.complete({ code: 'one-time', error: null })).toBe(true);
    await expect(done).resolves.toEqual(user);
    expect(s.exchange).toHaveBeenCalledWith({ code: 'one-time', codeVerifier: 'v'.repeat(43) });
    expect(flow.busy).toBe(false);
  });

  it('ignores a callback nothing is waiting for (an old link, a restarted app)', async () => {
    const flow = createNativeSignIn(shell());
    expect(await flow.complete({ code: 'x', error: null })).toBe(false);
  });

  it('turns access_denied into cancelled and other errors into failed', async () => {
    const s = shell();
    const flow = createNativeSignIn(s);
    const denied = flow.begin();
    await tick();
    await flow.complete({ code: null, error: 'access_denied' });
    await expect(denied).rejects.toMatchObject({ reason: 'cancelled' });
    const failed = flow.begin();
    await tick();
    await flow.complete({ code: null, error: 'failed' });
    await expect(failed).rejects.toMatchObject({ reason: 'failed' });
    expect(s.exchange).not.toHaveBeenCalled();
  });

  it('calls it cancelled when the app comes back without a callback', async () => {
    vi.useFakeTimers();
    const s = shell();
    const flow = createNativeSignIn(s);
    const outcome = flow.begin().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    s.resume();
    await vi.advanceTimersByTimeAsync(RETURN_GRACE_MS + 10);
    expect(await outcome).toBeInstanceOf(NativeSignInError);
  });

  it('keeps waiting when the callback arrives right after the app resumes', async () => {
    vi.useFakeTimers();
    const s = shell();
    const flow = createNativeSignIn(s);
    const done = flow.begin();
    await vi.advanceTimersByTimeAsync(0);
    s.resume();
    await flow.complete({ code: 'c', error: null });
    await vi.advanceTimersByTimeAsync(RETURN_GRACE_MS + 10);
    await expect(done).resolves.toEqual(user);
  });

  it('passes a failed exchange through (the API’s error, e.g. a banned account)', async () => {
    const s = shell();
    s.exchange.mockRejectedValueOnce(new Error('BANNED_USER'));
    const flow = createNativeSignIn(s);
    const done = flow.begin();
    await tick();
    await flow.complete({ code: 'c', error: null });
    await expect(done).rejects.toThrow('BANNED_USER');
  });

  it('a second tap replaces the first sign-in', async () => {
    const s = shell();
    const flow = createNativeSignIn(s);
    const first = flow.begin();
    await tick();
    const second = flow.begin();
    await expect(first).rejects.toMatchObject({ reason: 'cancelled' });
    await tick();
    await flow.complete({ code: 'c', error: null });
    await expect(second).resolves.toEqual(user);
  });
});
