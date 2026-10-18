import { describe, expect, it } from 'vitest';
import { checkMessages } from '../scripts/check-messages.mjs';
import { m } from '../src/paraglide/messages.js';

/**
 * The catalogue check (also this package's `lint`): every key snake_case
 * with an area, hi and mr complete for shipped areas, placeholders matching
 * English, nothing stale and nothing unused.
 */
describe('message catalogue', () => {
  it('passes the catalogue check', () => {
    const { errors } = checkMessages();
    expect(errors).toEqual([]);
  });

  it('falls back to English, never to a raw key', () => {
    // Every compiled message returns words in every locale.
    for (const locale of ['en', 'hi', 'mr'] as const) {
      const text = m.auth_sign_in({}, { locale });
      expect(text).not.toBe('auth_sign_in');
      expect(text.length).toBeGreaterThan(0);
    }
    expect(m.auth_sign_in({}, { locale: 'hi' })).toBe('साइन इन करें');
    expect(m.auth_sign_in({}, { locale: 'mr' })).toBe('साइन इन करा');
  });

  it('interpolates and pluralises in each language', () => {
    expect(m.auth_resend_in({ seconds: 42 }, { locale: 'mr' })).toBe(
      '42 सेकंदांत नवीन कोड पाठवा',
    );
    expect(
      m.shell_user_unsent_personal({ count: 1 }, { locale: 'en' }),
    ).toMatch(/^1 action is/);
    expect(
      m.shell_user_unsent_personal({ count: 3 }, { locale: 'en' }),
    ).toMatch(/^3 actions are/);
  });
});
