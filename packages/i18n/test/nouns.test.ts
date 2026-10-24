import { describe, expect, it } from 'vitest';
import { NOUN_KINDS, noun } from '../src/nouns';
import { m } from '../src/paraglide/messages.js';

const VERTICALS = ['restaurant', 'services', 'retail', 'default'] as const;

describe('noun(kind, vertical)', () => {
  it('keeps the restaurant words the app showed before I18N-1', () => {
    expect(noun('catalog', 'restaurant', { locale: 'en' })).toBe('Menu');
    expect(noun('catalog', 'restaurant', { locale: 'hi' })).toBe('मेन्यू');
    expect(noun('catalog', 'restaurant', { locale: 'mr' })).toBe('मेनू');
    expect(noun('order', 'restaurant', { locale: 'en' })).toBe('Order');
    expect(noun('table', 'restaurant', { locale: 'en' })).toBe('Table');
    expect(noun('ticket', 'restaurant', { locale: 'en' })).toBe('KOT');
  });

  it('names the catalog per vertical', () => {
    expect(noun('catalog', 'services', { locale: 'en' })).toBe('Services');
    expect(noun('catalog', 'retail', { locale: 'en' })).toBe('Products');
    expect(noun('catalog', 'default', { locale: 'en' })).toBe('Catalog');
    expect(noun('customer', 'services', { locale: 'en' })).toBe('Client');
  });

  it('reads an unknown vertical as default', () => {
    for (const kind of NOUN_KINDS) {
      expect(noun(kind, 'bakery', { locale: 'en' })).toBe(
        noun(kind, 'default', { locale: 'en' }),
      );
    }
  });

  it('has words for every kind, vertical and locale', () => {
    for (const kind of NOUN_KINDS)
      for (const vertical of VERTICALS)
        for (const locale of ['en', 'hi', 'mr'] as const) {
          const word = noun(kind, vertical, { locale });
          expect(word.length).toBeGreaterThan(0);
          expect(word).not.toMatch(/^noun_/);
        }
  });
});

describe('sentences with a vertical', () => {
  it('keep restaurant wording and switch the noun for others', () => {
    expect(
      m.nav_group_catalog({ vertical: 'restaurant' }, { locale: 'en' }),
    ).toBe('Menu & stock');
    expect(
      m.nav_group_catalog({ vertical: 'services' }, { locale: 'en' }),
    ).toBe('Services & stock');
    expect(m.nav_group_catalog({ vertical: 'retail' }, { locale: 'en' })).toBe(
      'Products & stock',
    );
    expect(m.nav_group_catalog({ vertical: 'default' }, { locale: 'en' })).toBe(
      'Catalog & stock',
    );
    expect(
      m.catalog_head(
        { vertical: 'restaurant', page: 'Items', business: 'Chai Point' },
        { locale: 'en' },
      ),
    ).toBe('Items · Menu · Chai Point');
    expect(
      m.catalog_ro_view({ vertical: 'restaurant' }, { locale: 'hi' }),
    ).toBe('आप मेन्यू देख सकते हैं। मैनेजर या मालिक इसे बदल सकते हैं।');
  });
});
