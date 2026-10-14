import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { TWO_FACTOR_PENDING_HEADER } from '@ocopus/domain/browser';
import {
  createBearerTransport,
  createPkcePair,
  createStaffAuth,
  downloadFileName,
  memoryDeviceIdStore,
  memoryDeviceKeyStore,
  memorySessionTokenStore,
  pkceChallenge,
} from '../src/index';

const API = 'http://localhost:3000';

function setup() {
  const tokens = memorySessionTokenStore(null);
  const transport = createBearerTransport({
    tokens,
    deviceIds: memoryDeviceIdStore(null),
    keys: memoryDeviceKeyStore(),
    platform: 'android',
  });
  return { tokens, transport };
}

describe('bearer transport: two-step verification without cookies', () => {
  it('keeps the sealed challenge in memory and sends it only on the code step', async () => {
    const { transport, tokens } = setup();
    const seen: Request[] = [];
    const responses = [
      new Response(JSON.stringify({ twoFactorRedirect: true }), {
        headers: { [TWO_FACTOR_PENDING_HEADER]: 'sealed.mac' },
      }),
      new Response('{}'),
      new Response(JSON.stringify({ user: { id: 'u1' } }), {
        headers: { 'set-auth-token': 'tok.sig', 'x-ocopus-device-id': 'dev-1' },
      }),
      new Response('{}'),
    ];
    const fetchImpl = vi.fn(async (req: Request) => {
      seen.push(req);
      return responses.shift()!;
    }) as unknown as typeof fetch;
    const f = transport.wrap(fetchImpl);

    await f(`${API}/api/auth/sign-in/email`, { method: 'POST', body: '{}' });
    expect(seen[0]!.headers.get(TWO_FACTOR_PENDING_HEADER)).toBeNull();

    // Another API call in between never carries it.
    await f(`${API}/api/v1/account/profile`);
    expect(seen[1]!.headers.get(TWO_FACTOR_PENDING_HEADER)).toBeNull();

    await f(`${API}/api/auth/two-factor/verify-totp`, { method: 'POST', body: '{}' });
    expect(seen[2]!.headers.get(TWO_FACTOR_PENDING_HEADER)).toBe('sealed.mac');
    expect(seen[2]!.credentials).toBe('omit');
    expect(await tokens.get()).toBe('tok.sig');

    // The session replaced it.
    await f(`${API}/api/auth/two-factor/verify-totp`, { method: 'POST', body: '{}' });
    expect(seen[3]!.headers.get(TWO_FACTOR_PENDING_HEADER)).toBeNull();
  });

  it('never forwards a caller-supplied copy, and forgets it on sign-out', async () => {
    const { transport } = setup();
    const seen: Request[] = [];
    const fetchImpl = vi.fn(async (req: Request) => {
      seen.push(req);
      return new Response('{}', {
        headers: seen.length === 1 ? { [TWO_FACTOR_PENDING_HEADER]: 'sealed.mac' } : {},
      });
    }) as unknown as typeof fetch;
    const f = transport.wrap(fetchImpl);
    await f(`${API}/api/auth/sign-in/email`, { method: 'POST' });
    await transport.forgetSession();
    await f(`${API}/api/auth/two-factor/verify-totp`, {
      method: 'POST',
      headers: { [TWO_FACTOR_PENDING_HEADER]: 'forged' },
    });
    expect(seen[1]!.headers.get(TWO_FACTOR_PENDING_HEADER)).toBeNull();
  });
});

describe('staff auth: native sign-in calls', () => {
  it('starts and exchanges through the given fetch, without cookies in bearer mode', async () => {
    const { transport, tokens } = setup();
    const seen: Request[] = [];
    const fetchImpl = vi.fn(async (req: Request) => {
      seen.push(req);
      return req.url.endsWith('/start')
        ? new Response(JSON.stringify({ url: `${API}/api/auth/native/oauth/begin?flow=f` }))
        : new Response(JSON.stringify({ user: { id: 'u1', email: 'a@b.c', name: 'A' } }), {
            headers: { 'set-auth-token': 'tok.sig' },
          });
    }) as unknown as typeof fetch;
    const auth = createStaffAuth({ baseUrl: API, fetch: transport.wrap(fetchImpl) });
    const { verifier, challenge } = await createPkcePair();
    const { url } = await auth.nativeOAuthStart({
      provider: 'google',
      codeChallenge: challenge,
      redirectUri: 'com.ocopuslabs.luna://auth/callback',
    });
    expect(url).toContain('/api/auth/native/oauth/begin');
    expect(seen[0]!.url).toBe(`${API}/api/auth/native/oauth/start`);
    expect(await seen[0]!.json()).toMatchObject({ provider: 'google', codeChallenge: challenge });
    const { user } = await auth.nativeOAuthExchange({
      code: 'c'.repeat(43),
      codeVerifier: verifier,
    });
    expect(user.id).toBe('u1');
    expect(seen[1]!.url).toBe(`${API}/api/auth/native/oauth/exchange`);
    expect(seen[1]!.headers.get('x-ocopus-device-sig')).toBeTruthy();
    expect(await tokens.get()).toBe('tok.sig');
  });
});

describe('PKCE', () => {
  it('makes a 43-character verifier and its S256 challenge (RFC 7636)', async () => {
    const { verifier, challenge } = await createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    // RFC 7636 appendix B.
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
});

describe('downloadFileName', () => {
  it('reads plain and RFC 5987 names and makes them safe', () => {
    expect(downloadFileName('attachment; filename="sales-2026-10.csv"', 'x')).toBe(
      'sales-2026-10.csv',
    );
    expect(downloadFileName('attachment; filename=team.csv', 'x')).toBe('team.csv');
    expect(downloadFileName("attachment; filename*=UTF-8''caf%C3%A9%20report.csv", 'x')).toBe(
      'café report.csv',
    );
    expect(downloadFileName('attachment; filename="../../etc/passwd"', 'x')).toBe('passwd');
    expect(downloadFileName('attachment; filename=".hidden"', 'x')).toBe('hidden');
    expect(downloadFileName(null, 'export.csv')).toBe('export.csv');
    expect(downloadFileName('attachment', 'export.csv')).toBe('export.csv');
  });
});
