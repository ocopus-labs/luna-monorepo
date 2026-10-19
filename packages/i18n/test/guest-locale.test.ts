import { describe, expect, it } from 'vitest';
import { parseAcceptLanguage, resolveGuestLocale } from '../src/locale';

describe('parseAcceptLanguage', () => {
  it('orders by q, then header order, and drops q=0 and *', () => {
    expect(parseAcceptLanguage('en-US,en;q=0.9,mr;q=0.95,hi;q=0,*;q=0.1')).toEqual(['en-US', 'mr', 'en']);
    expect(parseAcceptLanguage('mr-IN')).toEqual(['mr-IN']);
    expect(parseAcceptLanguage('')).toEqual([]);
    expect(parseAcceptLanguage(null)).toEqual([]);
    expect(parseAcceptLanguage(';;,;q=x')).toEqual([]);
  });
});

describe('resolveGuestLocale (i18n PR 4)', () => {
  const all = ['en', 'hi', 'mr'];

  it('follows ?lang, then the guest cookie, then the browser, then the business default', () => {
    expect(resolveGuestLocale({ query: 'mr', cookie: 'hi', browser: ['en'], offered: all })).toBe('mr');
    expect(resolveGuestLocale({ cookie: 'hi', browser: ['mr'], offered: all })).toBe('hi');
    expect(resolveGuestLocale({ browser: ['fr', 'mr-IN', 'hi'], offered: all })).toBe('mr');
    expect(resolveGuestLocale({ browser: ['fr'], offered: all, fallback: 'hi' })).toBe('hi');
    expect(resolveGuestLocale({ offered: all })).toBe('en');
  });

  it('never serves a language the business does not offer', () => {
    const enHi = ['en', 'hi'];
    expect(resolveGuestLocale({ browser: ['mr-IN', 'mr'], offered: enHi })).toBe('en');
    expect(resolveGuestLocale({ query: 'mr', cookie: 'mr', browser: ['mr'], offered: enHi, fallback: 'hi' })).toBe('hi');
    expect(resolveGuestLocale({ query: 'hi', offered: enHi })).toBe('hi');
  });

  it('is English only when nothing is offered, and the first offered when English is not', () => {
    expect(resolveGuestLocale({ browser: ['hi'] })).toBe('en');
    expect(resolveGuestLocale({ browser: ['hi'], offered: [] })).toBe('en');
    expect(resolveGuestLocale({ browser: ['en'], offered: ['mr'] })).toBe('mr');
  });
});
