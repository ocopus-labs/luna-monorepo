import { describe, expect, it } from 'vitest';
import { parseStoreHome } from '@ocopus/client-core';
import { businessJsonLd, shareText } from './share';

const home = (storefront: Record<string, unknown>) =>
  parseStoreHome({
    business: { id: 'b', name: 'Rasoi', slug: 'rasoi', type: 'restaurant', currency: 'INR', timezone: 'Asia/Kolkata' },
    store: { isOpen: true },
    ordering: { enabled: true },
    home: { landing: 'home', actions: ['menu'] },
    reviews: { public: true, dishRatings: true, summary: null },
    businessHours: { Monday: { open: '11:00', close: '23:00' }, Tuesday: { isClosed: true } },
    storefront,
  });

describe('business share data (CX2)', () => {
  it('folds owner text to one line and clips it', () => {
    expect(shareText('  a\n\n b  ')).toBe('a b');
    expect(shareText('x'.repeat(300), 10)).toBe(`${'x'.repeat(9)}…`);
  });

  it('describes a configured business with what the owner shows, never a rating', () => {
    const ld = businessJsonLd(
      home({
        configured: true,
        showHours: true,
        about: 'Family kitchen',
        contact: { phone: '+91 98', address: '14 Park Road', map: { lat: 18.5, lng: 73.8 } },
        social: [{ platform: 'instagram', url: 'https://www.instagram.com/rasoi/' }],
      }),
      { url: 'https://luna.menu/rasoi', menu: 'https://luna.menu/rasoi/menu' },
    );
    expect(ld).toMatchObject({
      '@type': 'Restaurant',
      name: 'Rasoi',
      url: 'https://luna.menu/rasoi',
      hasMenu: 'https://luna.menu/rasoi/menu',
      telephone: '+91 98',
      address: '14 Park Road',
      geo: { latitude: 18.5, longitude: 73.8 },
      sameAs: ['https://www.instagram.com/rasoi/'],
    });
    expect(ld.openingHoursSpecification).toEqual([
      { '@type': 'OpeningHoursSpecification', dayOfWeek: 'https://schema.org/Monday', opens: '11:00', closes: '23:00' },
    ]);
    expect(JSON.stringify(ld)).not.toMatch(/rating/i);
  });

  it('publishes no contact data before Guest pages is set up', () => {
    const ld = businessJsonLd(home({ configured: false, contact: { phone: '+91 98' } }), { url: 'u', menu: 'm' });
    expect(ld.telephone).toBeUndefined();
    expect(ld.description).toBeUndefined();
  });
});
