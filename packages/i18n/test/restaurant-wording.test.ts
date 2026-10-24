import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { noun } from '../src/nouns';
import { m } from '../src/paraglide/messages.js';

/**
 * I18N-1's parity net: every string that gained a `vertical` input reads,
 * for a restaurant, exactly as it did before (frozen in
 * `fixtures/restaurant-wording.json` from the pre-I18N-1 catalogue), in all
 * three languages. Keys folded into `noun()` compare with the noun.
 */
type Locale = 'en' | 'hi' | 'mr';
type Message = (
  inputs: Record<string, string>,
  options: { locale: Locale },
) => string;

const frozen = JSON.parse(
  readFileSync(
    new URL('./fixtures/restaurant-wording.json', import.meta.url),
    'utf8',
  ),
) as Record<string, Record<Locale, string>>;

/** Keys replaced by `noun('catalog', vertical)`. */
const FOLDED: Record<string, string> = {
  catalog_menu: 'catalog',
  nav_menu: 'catalog',
};

const messages = m as unknown as Record<string, Message | undefined>;

describe('restaurant wording is unchanged', () => {
  for (const [key, texts] of Object.entries(frozen)) {
    it(key, () => {
      for (const locale of ['en', 'hi', 'mr'] as const) {
        const before = texts[locale];
        const folded = FOLDED[key];
        if (folded) {
          expect(noun('catalog', 'restaurant', { locale })).toBe(before);
          continue;
        }
        const message = messages[key];
        expect(message, key).toBeTypeOf('function');
        // Placeholders echo themselves, so the output is the template.
        const inputs: Record<string, string> = { vertical: 'restaurant' };
        for (const [, name] of before.matchAll(/\{([a-zA-Z0-9_]+)\}/g))
          inputs[name!] = `{${name}}`;
        expect(message!(inputs, { locale })).toBe(before);
      }
    });
  }

  it('changes the words for the other verticals', () => {
    for (const key of Object.keys(frozen)) {
      if (FOLDED[key]) continue;
      const before = frozen[key]!.en;
      const inputs: Record<string, string> = {};
      for (const [, name] of before.matchAll(/\{([a-zA-Z0-9_]+)\}/g))
        inputs[name!] = `{${name}}`;
      const services = messages[key]!(
        { ...inputs, vertical: 'services' },
        { locale: 'en' },
      );
      expect(services, key).not.toBe(before);
    }
  });
});
