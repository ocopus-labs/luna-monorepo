import { describe, expect, it } from 'vitest';
import { BRAND, BRANDS, GUARDED_BRAND_NAMES, resolveBrand, salesEmailOf } from '../src/index';

describe('brand token', () => {
  it('ships the neutral placeholder until a name is chosen', () => {
    expect(BRAND).toBe(BRANDS.placeholder);
    expect(BRAND.domain).toBe('example.in');
  });

  it('keeps every preset internally consistent', () => {
    for (const b of Object.values(BRANDS)) {
      expect(new URL(b.siteUrl).hostname).toBe(b.domain);
      expect(new URL(b.appUrl).hostname).toBe(`app.${b.domain}`);
      expect(b.supportEmail.endsWith(`@${b.domain}`)).toBe(true);
    }
  });

  it('applies env overrides and normalises origins', () => {
    const b = resolveBrand({
      PUBLIC_SITE_URL: 'https://staging.example.in/',
      PUBLIC_APP_URL: 'http://localhost:5175/x',
      PUBLIC_SUPPORT_EMAIL: ' help@example.in ',
    });
    expect(b.siteUrl).toBe('https://staging.example.in');
    expect(b.appUrl).toBe('http://localhost:5175');
    expect(b.supportEmail).toBe('help@example.in');
    expect(salesEmailOf(b)).toBe('help@example.in');
  });

  it('picks a preset with PUBLIC_BRAND and rejects unknown ones', () => {
    expect(resolveBrand({ PUBLIC_BRAND: 'orvia' }).name).toBe(BRANDS.orvia.name);
    expect(salesEmailOf(resolveBrand({ PUBLIC_BRAND: 'menova' }))).toBe(BRANDS.menova.salesEmail);
    expect(() => resolveBrand({ PUBLIC_BRAND: 'nope' })).toThrow(/PUBLIC_BRAND/);
  });

  it('fails on a malformed URL or email instead of shipping it', () => {
    expect(() => resolveBrand({ PUBLIC_SITE_URL: 'example.in' })).toThrow(/PUBLIC_SITE_URL/);
    expect(() => resolveBrand({ PUBLIC_APP_URL: 'ftp://x.in' })).toThrow(/PUBLIC_APP_URL/);
    expect(() => resolveBrand({ PUBLIC_SUPPORT_EMAIL: 'nobody' })).toThrow(/PUBLIC_SUPPORT_EMAIL/);
  });

  it('guards the old names and every non-placeholder preset', () => {
    const lower = GUARDED_BRAND_NAMES.map((n) => n.toLowerCase());
    expect(lower).toEqual(expect.arrayContaining(['ocopus', 'restaurantpro', 'orvia', 'menova']));
    expect(lower).not.toContain(BRANDS.placeholder.name.toLowerCase());
  });
});
