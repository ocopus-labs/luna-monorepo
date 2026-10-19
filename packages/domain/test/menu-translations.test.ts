import { describe, expect, it } from 'vitest';
import {
  GUEST_LANGUAGES,
  localizedMenuDescription,
  localizedMenuName,
  matchesMenuSearch,
  menuNameTranslations,
  normaliseMenuTranslations,
  normaliseNameTranslations,
  projectStorefront,
  resolveStorefrontLanguages,
  resolveStorefrontSettings,
} from '../src/index';

describe('multilingual menu (i18n PR 4)', () => {
  const item = {
    name: 'Paneer Tikka',
    description: 'Smoky cottage cheese',
    translations: { hi: { name: 'पनीर टिक्का', description: 'धुएँदार पनीर' }, mr: { name: 'पनीर टिक्का ' } },
  };

  it('picks the translated name, else the stored one', () => {
    expect(localizedMenuName(item, 'hi')).toBe('पनीर टिक्का');
    expect(localizedMenuName(item, 'mr')).toBe('पनीर टिक्का');
    expect(localizedMenuName(item, 'en')).toBe('Paneer Tikka');
    expect(localizedMenuName({ name: 'Dal' }, 'hi')).toBe('Dal');
    expect(localizedMenuName({ name: 'Dal', translations: 'junk' }, 'hi')).toBe('Dal');
    expect(localizedMenuName({ name: 'Dal', translations: { hi: { name: '  ' } } }, 'hi')).toBe('Dal');
  });

  it('falls back to the stored description when only the name is translated', () => {
    expect(localizedMenuDescription(item, 'hi')).toBe('धुएँदार पनीर');
    expect(localizedMenuDescription(item, 'mr')).toBe('Smoky cottage cheese');
    expect(localizedMenuDescription({ description: null }, 'mr')).toBe('');
  });

  it('normalises what is stored: NFC, bidi stripped, capped, empty languages dropped', () => {
    const decomposed = 'क़'.normalize('NFD');
    const out = normaliseMenuTranslations(
      {
        hi: { name: ` ${decomposed}‮abc `, description: 'x'.repeat(900) },
        mr: { name: '', description: 'orphan' },
        fr: { name: 'Nope' },
      },
      { description: true },
    );
    expect(out).toEqual({ hi: { name: `${'क़'.normalize('NFC')}abc`, description: 'x'.repeat(500) } });
    expect(normaliseMenuTranslations({ hi: { name: ' ' } })).toBeUndefined();
    expect(normaliseMenuTranslations(null)).toBeUndefined();
    expect(normaliseMenuTranslations({ hi: { name: 'नाम', description: 'वर्णन' } })).toEqual({ hi: { name: 'नाम' } });
  });

  it('keeps only names for options and order lines', () => {
    expect(normaliseNameTranslations({ hi: { name: 'बड़ा', description: 'x' } })).toEqual({ hi: { name: 'बड़ा' } });
    expect(menuNameTranslations(item.translations)).toEqual({
      hi: { name: 'पनीर टिक्का' },
      mr: { name: 'पनीर टिक्का' },
    });
    expect(menuNameTranslations(undefined)).toBeUndefined();
  });

  it('searches every name, NFC-normalised', () => {
    expect(matchesMenuSearch(item, 'paneer')).toBe(true);
    expect(matchesMenuSearch(item, 'टिक्का')).toBe(true);
    expect(matchesMenuSearch(item, 'टिक्का'.normalize('NFD'))).toBe(true);
    expect(matchesMenuSearch(item, 'dal')).toBe(false);
    expect(matchesMenuSearch(item, '  ')).toBe(true);
  });
});

describe('guest languages (i18n PR 4)', () => {
  it('lists the launch languages', () => {
    expect(GUEST_LANGUAGES).toEqual(['en', 'hi', 'mr']);
  });

  it('defaults to English only; keeps the default among the offered', () => {
    expect(resolveStorefrontLanguages(undefined)).toEqual({ offered: ['en'], default: 'en' });
    expect(resolveStorefrontLanguages({ offered: ['mr', 'fr', 'en', 'mr'], default: 'mr' })).toEqual({
      offered: ['en', 'mr'],
      default: 'mr',
    });
    expect(resolveStorefrontLanguages({ offered: ['hi'], default: 'mr' })).toEqual({ offered: ['hi'], default: 'hi' });
    expect(resolveStorefrontLanguages({ offered: [] })).toEqual({ offered: ['en'], default: 'en' });
  });

  it('reads owner text translations and projects them with the languages', () => {
    const settings = resolveStorefrontSettings({
      about: 'Family kitchen',
      aboutTranslations: { hi: 'पारिवारिक रसोई', mr: '', fr: 'x' },
      announcement: { text: 'Diwali thali', translations: { mr: 'दिवाळी थाळी' } },
      featured: { title: 'Picks', itemIds: ['i1'], titleTranslations: { hi: 'ख़ास' } },
      languages: { offered: ['en', 'hi', 'mr'], default: 'hi' },
    });
    expect(settings.aboutTranslations).toEqual({ hi: 'पारिवारिक रसोई' });
    expect(settings.announcement?.translations).toEqual({ mr: 'दिवाळी थाळी' });
    expect(settings.featured.titleTranslations).toEqual({ hi: 'ख़ास' });

    const p = projectStorefront(
      { settings: { storefront: settings } },
      'online',
      new Date('2026-10-19T10:00:00Z'),
      () => null,
    );
    expect(p.languages).toEqual({ offered: ['en', 'hi', 'mr'], default: 'hi' });
    expect(p.announcement?.translations).toEqual({ mr: 'दिवाळी थाळी' });
    expect(p.aboutTranslations).toEqual({ hi: 'पारिवारिक रसोई' });
    expect(p.featured?.titleTranslations).toEqual({ hi: 'ख़ास' });
  });

  it('never translates the business description standing in for about', () => {
    const p = projectStorefront(
      { description: 'Bistro', settings: { storefront: { aboutTranslations: { hi: 'बिस्त्रो' } } } },
      'online',
      new Date(),
      () => null,
    );
    expect(p.about).toBe('Bistro');
    expect(p.aboutTranslations).toBeUndefined();
  });
});
