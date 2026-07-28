import { frontendOrigins, primaryFrontendUrl } from './frontend-url.util';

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
});
