import { describe, expect, it } from 'vitest';
import { loginUrl, postSignInPath, returnToFromUrl, safeReturnTo } from '../src';

describe('safeReturnTo (FND-FR-22)', () => {
  it.each([
    '//evil.com',
    '/\\evil.com',
    'https://evil.com',
    '%2F%2Fevil.com',
    '/%2F%2Fevil.com',
    '/%252F%252Fevil.com',
    '/\t/evil.com',
    'javascript:alert(1)',
    '/javascript:alert(1)',
    '/login',
    '/login?returnTo=/x',
    '/register/',
    'dashboard',
    '',
    '/%E0%A4%A',
  ])('rejects %j', (value) => {
    expect(safeReturnTo(value)).toBe('/dashboard');
  });

  it('rejects non-strings', () => {
    expect(safeReturnTo(undefined)).toBe('/dashboard');
    expect(safeReturnTo(null)).toBe('/dashboard');
    expect(safeReturnTo(['/x'])).toBe('/dashboard');
  });

  it.each(['/franchise/x?tab=team', '/restaurant/acme/orders?x=1#top', '/dashboard', '/loginx'])(
    'keeps %j',
    (value) => {
      expect(safeReturnTo(value)).toBe(value);
    },
  );

  it('round-trips path and query from a URL', () => {
    const url = new URL('https://app.test/franchise/x?tab=team');
    expect(safeReturnTo(returnToFromUrl(url))).toBe('/franchise/x?tab=team');
  });

  it('builds a login URL with a safe returnTo and reason', () => {
    expect(loginUrl('/orders?x=1', 'session-expired')).toBe(
      '/login?returnTo=%2Forders%3Fx%3D1&reason=session-expired',
    );
    expect(loginUrl('//evil.com')).toBe('/login?returnTo=%2Fdashboard');
  });
});

describe('postSignInPath (FND-FR-23)', () => {
  it('sends super admins to /admin unless returnTo is under /admin', () => {
    expect(postSignInPath({ role: 'super_admin' }, '/restaurant/x')).toBe('/admin');
    expect(postSignInPath({ role: 'super_admin' }, '/admin/users?q=1')).toBe('/admin/users?q=1');
    expect(postSignInPath({ role: 'super_admin' }, '/administrator')).toBe('/admin');
  });

  it('sends everyone else to returnTo or /dashboard', () => {
    expect(postSignInPath({ role: 'user' }, '/restaurant/x/orders')).toBe('/restaurant/x/orders');
    expect(postSignInPath({}, '//evil.com')).toBe('/dashboard');
  });
});
