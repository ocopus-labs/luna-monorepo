import { useSecureCookies, cookieDomain } from './cookie-security.util';

describe('cookie-security.util', () => {
  const originalDomain = process.env.COOKIE_DOMAIN;

  afterEach(() => {
    if (originalDomain === undefined) delete process.env.COOKIE_DOMAIN;
    else process.env.COOKIE_DOMAIN = originalDomain;
  });

  describe('useSecureCookies', () => {
    it('is true only for https base URLs', () => {
      expect(useSecureCookies('https://backend.example.com')).toBe(true);
      expect(useSecureCookies('http://localhost:3000')).toBe(false);
    });

    it('ignores NODE_ENV', () => {
      const prev = process.env.NODE_ENV;
      (process.env as Record<string, string>).NODE_ENV = 'production';
      // The regression this guards: a staging-shaped .env used locally used to
      // emit Secure cookies over http, which the browser silently dropped.
      expect(useSecureCookies('http://localhost:3000')).toBe(false);
      (process.env as Record<string, string>).NODE_ENV = prev ?? 'test';
    });

    it('returns false for an unparseable base URL rather than throwing', () => {
      expect(useSecureCookies('not a url')).toBe(false);
      expect(useSecureCookies('')).toBe(false);
    });
  });

  describe('cookieDomain', () => {
    it('is undefined when COOKIE_DOMAIN is unset or blank', () => {
      delete process.env.COOKIE_DOMAIN;
      expect(cookieDomain('https://backend.example.com')).toBeUndefined();

      process.env.COOKIE_DOMAIN = '   ';
      expect(cookieDomain('https://backend.example.com')).toBeUndefined();
    });

    it('applies the domain to an exact host match and to subdomains', () => {
      process.env.COOKIE_DOMAIN = 'example.com';
      expect(cookieDomain('https://example.com')).toBe('example.com');
      expect(cookieDomain('https://backend.example.com')).toBe('example.com');
    });

    it('tolerates a leading dot', () => {
      process.env.COOKIE_DOMAIN = '.example.com';
      expect(cookieDomain('https://backend.example.com')).toBe('example.com');
    });

    it('is undefined when the domain does not cover the host', () => {
      // The local-dev case: a production COOKIE_DOMAIN would otherwise be
      // attached to a localhost cookie, which the browser rejects outright.
      process.env.COOKIE_DOMAIN = 'example.com';
      expect(cookieDomain('http://localhost:3000')).toBeUndefined();
    });

    it('does not treat a suffix match as a subdomain match', () => {
      process.env.COOKIE_DOMAIN = 'example.com';
      expect(cookieDomain('https://notexample.com')).toBeUndefined();
    });
  });
});
