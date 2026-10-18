import { describe, expect, it } from 'vitest';
import {
  dateLocale,
  formattingLocale,
  resolveLocale,
  toLanguageTag,
  toLunaLocale,
} from '../src/locale';

describe('toLunaLocale', () => {
  it.each([
    ['hi-IN', 'hi'],
    ['mr', 'mr'],
    ['en-IN', 'en'],
    ['en-GB', 'en'],
    ['HI_in', 'hi'],
    [' mr-IN ', 'mr'],
  ])('%s → %s', (tag, locale) => expect(toLunaLocale(tag)).toBe(locale));

  it.each(['fr', 'ta-IN', '', 'x', null, undefined])('%s → null', (tag) =>
    expect(toLunaLocale(tag as string | null | undefined)).toBeNull(),
  );

  it('stores region-qualified tags', () => {
    expect(toLanguageTag('mr')).toBe('mr-IN');
    expect(toLanguageTag('en')).toBe('en-IN');
  });
});

describe('resolveLocale (device → user → business → browser → en)', () => {
  it('falls back to English with nothing set', () => {
    expect(resolveLocale({})).toBe('en');
  });

  it('a device override beats the person, the business and the browser', () => {
    expect(
      resolveLocale({
        device: 'mr',
        user: 'hi-IN',
        business: 'en-IN',
        browser: ['hi'],
      }),
    ).toBe('mr');
  });

  it('the person beats the business', () => {
    expect(
      resolveLocale({ device: null, user: 'hi-IN', business: 'mr-IN' }),
    ).toBe('hi');
  });

  it('the business applies when the person has none', () => {
    expect(resolveLocale({ user: null, business: 'mr-IN' })).toBe('mr');
  });

  it('skips a language we do not ship and keeps looking', () => {
    expect(resolveLocale({ device: 'ta-IN', user: 'fr', business: 'hi' })).toBe(
      'hi',
    );
  });

  it('guests: the first supported browser language', () => {
    expect(resolveLocale({ browser: ['fr-FR', 'mr-IN', 'hi'] })).toBe('mr');
    expect(resolveLocale({ browser: ['fr-FR', 'de'] })).toBe('en');
  });
});

describe('formatting locale split', () => {
  it('numbers and money are en-IN by default and for hi and mr', () => {
    for (const ui of ['hi', 'mr', 'hi-IN', 'mr-IN', 'en-IN', undefined, null]) {
      expect(formattingLocale(ui)).toBe('en-IN');
    }
  });

  it('any other explicit locale passes through', () => {
    expect(formattingLocale('en')).toBe('en');
    expect(formattingLocale('de-DE')).toBe('de-DE');
    expect(dateLocale('de-DE')).toBe('de-DE');
  });

  it('dates keep Western digits in hi and mr', () => {
    expect(dateLocale('en')).toBe('en-IN');
    expect(dateLocale('hi')).toBe('hi-IN-u-nu-latn');
    expect(dateLocale('mr-IN')).toBe('mr-IN-u-nu-latn');
    expect(dateLocale()).toBe('en-IN');
  });

  it('en-IN money is lakh-grouped with Western digits (ICU check)', () => {
    const inr = new Intl.NumberFormat(formattingLocale('mr'), {
      style: 'currency',
      currency: 'INR',
    });
    expect(inr.format(1234567.5)).toBe('₹12,34,567.50');
  });

  it('hi and mr dates have local month names and Western digits (ICU check)', () => {
    const day = new Date(Date.UTC(2026, 9, 6, 8, 35));
    const fmt = (ui: string) =>
      new Intl.DateTimeFormat(dateLocale(ui), {
        timeZone: 'Asia/Kolkata',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(day);
    expect(fmt('hi')).toBe('6 अक्टू॰ 2026');
    expect(fmt('mr')).toBe('6 ऑक्टो, 2026');
    expect(fmt('en')).toBe('6 Oct 2026');
  });
});
