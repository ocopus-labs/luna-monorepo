import { isRedirect } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';

const { GET } = await import('../../routes/(public)/+server');

function caught(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a redirect');
}

function request(path: string, cookie?: string) {
  const headers = new Headers(cookie ? { cookie } : {});
  return {
    url: new URL(`http://app.test${path}`),
    request: new Request(`http://app.test${path}`, { headers }),
  };
}

describe('`/` redirects to `/launch` (never a page)', () => {
  it.each([
    ['signed out', undefined],
    ['signed in', 'better-auth.session_token=abc.def'],
  ])('%s: a 307 to /launch', (_label, cookie) => {
    const error = caught(() => GET(request('/', cookie) as never));
    expect(isRedirect(error)).toBe(true);
    expect(error).toMatchObject({ status: 307, location: '/launch' });
  });

  it('keeps the query string', () => {
    const error = caught(() => GET(request('/?source=pwa&utm_source=qr') as never));
    expect(error).toMatchObject({ status: 307, location: '/launch?source=pwa&utm_source=qr' });
  });
});
