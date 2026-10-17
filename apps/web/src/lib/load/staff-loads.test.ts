import { isHttpError, isRedirect } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';
import { load as protectedLoad } from '../../routes/(protected)/+layout';
import { load as authLoad } from '../../routes/(auth)/+layout';

/**
 * The staff route classes still guard the same way now that their loads are
 * universal (TAURI-02, PRD 00 §5.1): they run through SvelteKit's `fetch`
 * against the API, on the server first and in the browser afterwards.
 */

type Routes = Record<string, unknown | ((req: Request) => Response)>;

function fakeFetch(routes: Routes) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const path = new URL(req.url).pathname;
    const match = Object.entries(routes).find(([suffix]) => path.endsWith(suffix));
    if (!match) return new Response('{"message":"not found"}', { status: 404 });
    const value = match[1];
    if (value instanceof Error) throw value;
    if (typeof value === 'function') return (value as (r: Request) => Response)(req);
    return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  });
}

function event(path: string, routes: Routes) {
  return {
    url: new URL(`http://app.test${path}`),
    fetch: fakeFetch(routes) as unknown as typeof fetch,
    depends: vi.fn(),
    untrack: <T>(fn: () => T) => fn(),
    parent: async () => ({}),
    setHeaders: vi.fn(),
  } as never;
}

async function outcome(run: () => unknown) {
  try {
    return { data: await run() };
  } catch (thrown) {
    return { thrown };
  }
}

const user = {
  id: 'u1',
  email: 'asha@example.in',
  name: 'Asha',
  emailVerified: true,
  role: 'user',
};
const session = { user, session: { id: 's1', expiresAt: '2026-10-20T00:00:00Z' } };
const acknowledged = {
  currentVersion: '2.0',
  acknowledgedVersion: '2.0',
  acknowledgedAt: '2026-10-17T00:00:00.000Z',
  required: false,
  optional: { marketing: false, analytics: false },
};

describe('(protected) layout load', () => {
  it('no session: /login with the way back', async () => {
    const { thrown } = await outcome(() =>
      protectedLoad(event('/restaurant/acme/pos?x=1', { '/get-session': null })),
    );
    expect(isRedirect(thrown)).toBe(true);
    expect((thrown as { location: string }).location).toBe(
      `/login?returnTo=${encodeURIComponent('/restaurant/acme/pos?x=1')}`,
    );
  });

  it('API unreachable: the retry screen, never /login (FND-FR-25)', async () => {
    const { thrown } = await outcome(() =>
      protectedLoad(event('/dashboard', { '/get-session': new TypeError('fetch failed') })),
    );
    expect(isHttpError(thrown)).toBe(true);
    expect(thrown).toMatchObject({ status: 503, body: { kind: 'unreachable' } });
  });

  it('notice not acknowledged at the current version: held on /consent (AUTH-FR-30, PR-5)', async () => {
    const { thrown } = await outcome(() =>
      protectedLoad(
        event('/dashboard', {
          '/get-session': session,
          '/consents/notice': { ...acknowledged, acknowledgedVersion: '1.0', required: true },
          '/maintenance': { on: false },
        }),
      ),
    );
    expect(isRedirect(thrown)).toBe(true);
    expect((thrown as { location: string }).location).toBe('/consent?returnTo=%2Fdashboard');
  });

  it('signed in: the user, with nothing from the session row but the impersonator', async () => {
    const { data } = await outcome(() =>
      protectedLoad(
        event('/dashboard', {
          '/get-session': session,
          '/consents/notice': acknowledged,
          '/maintenance': { on: false },
        }),
      ),
    );
    expect(data).toMatchObject({
      user: { id: 'u1', email: 'asha@example.in', role: 'user' },
      impersonatedBy: null,
      impersonation: null,
    });
  });
});

describe('(auth) layout load', () => {
  it('bounces a signed-in user to where they were going (AUTH-FR-07)', async () => {
    const { thrown } = await outcome(() =>
      authLoad(event('/login?returnTo=%2Frestaurant%2Facme%2Fpos', { '/get-session': session })),
    );
    expect(isRedirect(thrown)).toBe(true);
    expect((thrown as { location: string }).location).toBe('/restaurant/acme/pos');
  });

  it('API down: renders with a notice instead of pretending to be signed out', async () => {
    const { data } = await outcome(() =>
      authLoad(event('/login', { '/get-session': new TypeError('fetch failed') })),
    );
    expect(data).toEqual({ apiDown: true });
  });
});
