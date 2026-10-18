import { describe, expect, it, vi } from 'vitest';

vi.mock('@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2?url', () => ({
  default: '/_app/immutable/assets/fraunces.woff2',
}));
vi.mock('@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2?url', () => ({
  default: '/_app/immutable/assets/nunito.woff2',
}));
vi.mock('@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2?url', () => ({
  default: '/_app/immutable/assets/outfit.woff2',
}));

import { BUSINESS_PALETTES, deriveAccentTokens, type AccentTokens } from '@ocopus/domain/browser';
import { announcementCookieName, announcementDismissed } from './announcement';
import { guestFontHref } from './guest-fonts';
import {
  accentStyle,
  effectiveGuestTheme,
  guestRootAttributes,
  oklchCss,
  syncGuestRoot,
} from './guest-theme';

const tokens = deriveAccentTokens('#1e3a8a', 'luna') as AccentTokens;

describe('accentStyle (GC2: numbers only reach CSS)', () => {
  it('writes the six roles for light and dark as fixed-precision oklch()', () => {
    const style = accentStyle(tokens);
    const decls = style.split(';');
    expect(decls).toHaveLength(12);
    for (const d of decls) {
      expect(d).toMatch(/^--ga-(d-)?(p|pf|pi|r|a|af):oklch\(\d(\.\d{1,4})? \d(\.\d{1,4})? \d{1,3}(\.\d{1,2})?\)$/);
    }
    expect(style.startsWith('--ga-p:')).toBe(true);
    expect(style).toContain(';--ga-d-p:');
  });

  it('clamps out-of-range and non-finite numbers', () => {
    expect(oklchCss({ l: 1.7, c: -1, h: 725 })).toBe('oklch(1 0 5)');
    expect(oklchCss({ l: Number.NaN, c: Number.POSITIVE_INFINITY, h: -30 })).toBe('oklch(0 0 330)');
    expect(oklchCss({ l: 0.123456, c: 0.0987654, h: 123.4567 })).toBe('oklch(0.1235 0.0988 123.46)');
  });

  it('formats every accent the solver can produce, on every base', () => {
    for (const base of BUSINESS_PALETTES) {
      for (const hex of ['#ffd400', '#f5f5f5', '#000000', '#e11d48', '#0ea5e9']) {
        const t = deriveAccentTokens(hex, base);
        if (!t) continue;
        expect(accentStyle(t)).not.toMatch(/NaN|Infinity|[<>"'&]/);
      }
    }
  });
});

describe('guestRootAttributes', () => {
  it('is empty for no theme or an all-default one, so an untouched business paints as before', () => {
    expect(guestRootAttributes(undefined)).toBe('');
    expect(guestRootAttributes({ mode: 'auto', font: 'default', accent: null })).toBe('');
    expect(effectiveGuestTheme({ mode: 'auto', font: 'default', accent: null })).toBeNull();
  });

  it('forces the mode, names the font and carries the accent style', () => {
    const attrs = guestRootAttributes({ mode: 'dark', font: 'serif', accent: tokens });
    expect(attrs).toContain('data-guest-theme="dark"');
    expect(attrs).toContain('data-guest-font="serif"');
    expect(attrs).toContain(`data-guest-accent style="${accentStyle(tokens)}"`);
  });

  it('never writes a mode or font outside the enums', () => {
    const attrs = guestRootAttributes({
      mode: 'evil" onload="x' as never,
      font: '<script>' as never,
      accent: null,
    });
    expect(attrs).toBe('');
  });
});

describe('guestFontHref', () => {
  it('preloads only a picked font', () => {
    expect(guestFontHref('default')).toBeNull();
    expect(guestFontHref(undefined)).toBeNull();
    expect(guestFontHref('serif')).toBe('/_app/immutable/assets/fraunces.woff2');
    expect(guestFontHref('rounded')).toBe('/_app/immutable/assets/nunito.woff2');
    expect(guestFontHref('geometric')).toBe('/_app/immutable/assets/outfit.woff2');
  });
});

/** A tiny stand-in for <html>: attributes, a class list and inline custom properties. */
function fakeRoot() {
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const props = new Map<string, string>();
  return {
    attrs,
    classes,
    props,
    hasAttribute: (n: string) => attrs.has(n),
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    removeAttribute: (n: string) => void attrs.delete(n),
    classList: {
      toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c), on),
    },
    style: {
      getPropertyValue: (p: string) => props.get(p) ?? '',
      setProperty: (p: string, v: string) => void props.set(p, v),
      removeProperty: (p: string) => void props.delete(p),
    },
  };
}

describe('syncGuestRoot (client navigation)', () => {
  it('puts the theme on and takes it off again, handing back the device theme', () => {
    const root = fakeRoot();
    syncGuestRoot(root as never, { mode: 'dark', font: 'rounded', accent: tokens }, () => false);
    expect(root.attrs.get('data-guest-theme')).toBe('dark');
    expect(root.classes.has('dark')).toBe(true);
    expect(root.attrs.get('data-guest-font')).toBe('rounded');
    expect(root.attrs.has('data-guest-accent')).toBe(true);
    expect(root.props.size).toBe(12);

    syncGuestRoot(root as never, null, () => false);
    expect(root.attrs.size).toBe(0);
    expect(root.props.size).toBe(0);
    expect(root.classes.has('dark')).toBe(false);
  });

  it('leaves the device theme alone when no mode was forced', () => {
    const root = fakeRoot();
    root.classes.add('dark');
    syncGuestRoot(root as never, { mode: 'auto', font: 'default', accent: tokens }, () => false);
    expect(root.classes.has('dark')).toBe(true);
    syncGuestRoot(root as never, undefined, () => false);
    expect(root.classes.has('dark')).toBe(true);
  });
});

describe('announcement dismissal', () => {
  it('one cookie per business, with a safe name', () => {
    expect(announcementCookieName('the-kitchen')).toBe('sf_ann_the-kitchen');
    expect(announcementCookieName('Bad Slug;=x')).toBe('sf_ann_badslugx');
  });

  it('hides only the announcement whose id was dismissed', () => {
    expect(announcementDismissed({ id: 'abc' }, 'abc')).toBe(true);
    expect(announcementDismissed({ id: 'abc' }, 'old')).toBe(false);
    expect(announcementDismissed({ id: '' }, '')).toBe(false);
    expect(announcementDismissed(null, 'abc')).toBe(false);
  });
});
