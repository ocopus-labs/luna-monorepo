import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '@ocopus/i18n/runtime';
import {
  formatCount,
  formatDate,
  formatDateTime,
  formatDayKey,
  formatMoney,
  formatRelative,
  formatUserTime,
} from '../src';

/**
 * The UI language changes words, never digits (i18n-plan §3.3, PR 1
 * acceptance): money is `₹12,34,567.50` in en, hi and mr; dates use the
 * language's month names with Western digits.
 */
type Ui = 'en' | 'hi' | 'mr';
const setUi = (locale: Ui) => overwriteGetLocale(() => locale);
afterEach(() => setUi('en'));

const instant = '2026-10-06T08:35:00Z'; // 14:05 IST

describe.each<Ui>(['en', 'hi', 'mr'])('UI language %s', (ui) => {
  it('money and counts stay en-IN (lakh grouping, Western digits)', () => {
    setUi(ui);
    expect(formatMoney('1234567.5', 'INR')).toBe('₹12,34,567.50');
    expect(formatMoney('1234567.5', 'INR', { locale: `${ui}-IN` })).toBe('₹12,34,567.50');
    expect(formatCount(184300)).toBe('1,84,300');
  });

  it('dates never use Devanagari digits', () => {
    setUi(ui);
    expect(formatDateTime(instant)).not.toMatch(/[०-९]/);
    expect(formatDayKey('2026-10-07')).not.toMatch(/[०-९]/);
  });
});

describe('localised dates', () => {
  it('Hindi: 6 अक्टू॰ 2026', () => {
    setUi('hi');
    expect(formatDate(instant)).toBe('6 अक्टू॰ 2026');
  });

  it('Marathi: 6 ऑक्टो, 2026', () => {
    setUi('mr');
    expect(formatDate(instant)).toBe('6 ऑक्टो, 2026');
  });

  it('English keeps the compact day key', () => {
    expect(formatDayKey('2026-10-07')).toBe('Wed 7 Oct');
  });

  it('other languages keep their own day-key order', () => {
    setUi('mr');
    expect(formatDayKey('2026-10-07')).toBe('बुध, 7 ऑक्टो');
  });

  it('12-hour time keeps Western digits and a lower-case period', () => {
    setUi('mr');
    expect(
      formatUserTime(instant, {
        timeZone: 'Asia/Kolkata',
        dateFormat: 'DD/MM/YYYY',
        timeFormat: '12h',
      }),
    ).toBe('2:05 pm');
  });
});

describe('formatRelative', () => {
  const now = '2026-10-06T12:00:00Z';

  it('"just now" is a message', () => {
    expect(formatRelative('2026-10-06T11:59:50Z', now)).toBe('just now');
    setUi('hi');
    expect(formatRelative('2026-10-06T11:59:50Z', now)).toBe('अभी');
    setUi('mr');
    expect(formatRelative('2026-10-06T11:59:50Z', now)).toBe('आत्ताच');
  });

  it('Hindi avoids the ambiguous कल for a day away', () => {
    setUi('hi');
    expect(formatRelative('2026-10-05T12:00:00Z', now)).toBe('1 दिन पहले');
    setUi('en');
    expect(formatRelative('2026-10-05T12:00:00Z', now)).toBe('yesterday');
  });
});
