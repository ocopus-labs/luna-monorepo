import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BRAND, BRANDS, GUARDED_BRAND_NAMES, resolveBrand, salesEmailOf } from '../src/index';

describe('brand token', () => {
  it('ships Luna by Ocopus Labs', () => {
    expect(BRAND).toBe(BRANDS.luna);
    expect(BRAND.name).toBe('Luna');
    expect(BRAND.company).toBe('Ocopus Labs');
    expect(BRAND.endorsed).toBe('Luna by Ocopus Labs');
    expect(resolveBrand({ PUBLIC_SITE_URL: 'https://x.in' }).endorsed).toBe('Luna by Ocopus Labs');
  });

  it('ships the logo files and the palette', () => {
    expect(BRAND.wordmark).toBe('wordmark.svg');
    for (const f of [BRAND.mark, BRAND.wordmark!, 'favicon.svg', 'app-icon.svg', 'app-icon-maskable.svg']) {
      const svg = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../assets', f), 'utf8');
      expect(svg, f).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 [\d.]+ [\d.]+"/);
      // Mark and word only: no tagline, no live text.
      expect(svg, f).not.toMatch(/<text|BILLING/i);
    }
    expect(BRAND.colors?.lime.hex).toBe('#C9F36A');
  });

  it('keeps the placeholder domain until one is chosen', () => {
    // TODO(domain): update when the domain is registered.
    expect(BRAND.domain).toBe('example.in');
  });

  it('has no shortlist presets left', () => {
    expect(Object.keys(BRANDS).sort()).toEqual(['luna', 'placeholder']);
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
    expect(resolveBrand({ PUBLIC_BRAND: 'placeholder' }).name).toBe(BRANDS.placeholder.name);
    expect(resolveBrand({ PUBLIC_BRAND: 'luna' }).company).toBe('Ocopus Labs');
    expect(salesEmailOf(resolveBrand({ PUBLIC_BRAND: 'luna' }))).toBe(BRANDS.luna.supportEmail);
    expect(() => resolveBrand({ PUBLIC_BRAND: 'nope' })).toThrow(/PUBLIC_BRAND/);
  });

  it('fails on a malformed URL or email instead of shipping it', () => {
    expect(() => resolveBrand({ PUBLIC_SITE_URL: 'example.in' })).toThrow(/PUBLIC_SITE_URL/);
    expect(() => resolveBrand({ PUBLIC_APP_URL: 'ftp://x.in' })).toThrow(/PUBLIC_APP_URL/);
    expect(() => resolveBrand({ PUBLIC_SUPPORT_EMAIL: 'nobody' })).toThrow(/PUBLIC_SUPPORT_EMAIL/);
  });

  it('guards the old names and every non-placeholder preset', () => {
    const lower = GUARDED_BRAND_NAMES.map((n) => n.toLowerCase());
    expect(lower).toEqual(expect.arrayContaining(['ocopus', 'restaurantpro', 'orvia', 'menova', 'luna']));
    expect(lower).not.toContain(BRANDS.placeholder.name.toLowerCase());
  });
});

describe('API mirror', () => {
  // The API is CommonJS and keeps its own copy of the name and company
  // (apps/api/src/lib/branding/brand.ts). Fail when the two drift.
  it('apps/api brand.ts names the same product and company', () => {
    const file = join(dirname(fileURLToPath(import.meta.url)), '../../../apps/api/src/lib/branding/brand.ts');
    const src = readFileSync(file, 'utf8');
    expect(src).toContain(`export const PRODUCT_NAME = '${BRAND.name}';`);
    expect(src).toContain(`export const COMPANY_NAME = '${BRAND.company}';`);
  });

  it('the web app stylesheet carries the same brand colours', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../apps/web/src/app.css'), 'utf8');
    for (const [k, c] of Object.entries(BRAND.colors!)) expect(css).toContain(`--brand-${k}: ${c.oklch};`);
  });
});
