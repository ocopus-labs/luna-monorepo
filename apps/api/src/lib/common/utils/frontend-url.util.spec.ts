import {
  frontendOrigins,
  isFrontendUrl,
  marketingOrigins,
  primaryFrontendUrl,
  riderLinkUrl,
} from './frontend-url.util';

describe('frontend-url.util', () => {
  const original = process.env.FRONTEND_URL;

  afterEach(() => {
    if (original === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = original;
  });

  describe('frontendOrigins', () => {
    it('returns a single configured origin', () => {
      process.env.FRONTEND_URL = 'https://app.example.com';
      expect(frontendOrigins()).toEqual(['https://app.example.com']);
    });

    it('splits a comma-separated list', () => {
      process.env.FRONTEND_URL =
        'http://localhost:5173,https://app.example.com';
      expect(frontendOrigins()).toEqual([
        'http://localhost:5173',
        'https://app.example.com',
      ]);
    });

    it('trims whitespace and strips trailing slashes', () => {
      process.env.FRONTEND_URL = ' http://localhost:5173/ , https://a.com/ ';
      expect(frontendOrigins()).toEqual([
        'http://localhost:5173',
        'https://a.com',
      ]);
    });

    it('drops empty entries so no blank origin reaches an allowlist', () => {
      process.env.FRONTEND_URL = 'https://a.com,,  ,https://b.com,';
      expect(frontendOrigins()).toEqual(['https://a.com', 'https://b.com']);
    });

    it('falls back to localhost when unset or empty', () => {
      delete process.env.FRONTEND_URL;
      expect(frontendOrigins()).toEqual(['http://localhost:5173']);

      process.env.FRONTEND_URL = ' , ';
      expect(frontendOrigins()).toEqual(['http://localhost:5173']);
    });
  });

  describe('primaryFrontendUrl', () => {
    it('returns the first origin, not the raw comma-joined string', () => {
      process.env.FRONTEND_URL =
        'https://app.example.com,http://localhost:5173';
      expect(primaryFrontendUrl()).toBe('https://app.example.com');
    });

    it('produces a usable link base', () => {
      process.env.FRONTEND_URL =
        'https://app.example.com/,http://localhost:5173';
      expect(`${primaryFrontendUrl()}/reset-password?token=abc`).toBe(
        'https://app.example.com/reset-password?token=abc',
      );
    });
  });

  // BE-39: checkout `returnUrl` allowlist.
  describe('isFrontendUrl', () => {
    beforeEach(() => {
      process.env.FRONTEND_URL =
        'http://localhost:5173,https://app.example.com/';
    });

    it.each([
      'https://app.example.com/dashboard/billing?x=1',
      'https://app.example.com',
      'http://localhost:5173/dashboard/subscriptions/result',
    ])('accepts %s', (url) => {
      expect(isFrontendUrl(url)).toBe(true);
    });

    it.each([
      'https://evil.test/dashboard',
      'https://app.example.com.evil.test/',
      'https://app.example.com@evil.test/',
      'https://user:pw@app.example.com/',
      'http://app.example.com/', // scheme is part of the origin
      'https://app.example.com:8443/',
      'http://localhost:5174/',
      'javascript:alert(1)',
      '//evil.test/x',
      '/dashboard/billing',
      'not a url',
    ])('refuses %s', (url) => {
      expect(isFrontendUrl(url)).toBe(false);
    });
  });

  describe('marketingOrigins', () => {
    const original = process.env.MARKETING_URL;
    afterEach(() => {
      if (original === undefined) delete process.env.MARKETING_URL;
      else process.env.MARKETING_URL = original;
    });

    it('is empty by default and splits a comma-separated list', () => {
      delete process.env.MARKETING_URL;
      expect(marketingOrigins()).toEqual([]);
      process.env.MARKETING_URL = 'https://example.in/, ,http://localhost:4321';
      expect(marketingOrigins()).toEqual([
        'https://example.in',
        'http://localhost:4321',
      ]);
    });

    it('does not make a marketing origin a frontend URL', () => {
      process.env.FRONTEND_URL = 'https://app.example.in';
      process.env.MARKETING_URL = 'https://example.in';
      expect(isFrontendUrl('https://example.in/x')).toBe(false);
    });
  });
});

describe('riderLinkUrl (CX7)', () => {
  const saved = { g: process.env.GUEST_ORIGIN, f: process.env.FRONTEND_URL };
  afterEach(() => {
    if (saved.g === undefined) delete process.env.GUEST_ORIGIN;
    else process.env.GUEST_ORIGIN = saved.g;
    if (saved.f === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = saved.f;
  });

  it('is the short /r/ link on the guest host', () => {
    process.env.GUEST_ORIGIN = 'https://luna.menu';
    expect(riderLinkUrl('tok')).toBe('https://luna.menu/r/tok');
  });

  it('is the app route on a single origin, where /r/ is a staff path', () => {
    delete process.env.GUEST_ORIGIN;
    process.env.FRONTEND_URL = 'https://app.example.in';
    expect(riderLinkUrl('tok')).toBe('https://app.example.in/rider/tok');
  });
});
