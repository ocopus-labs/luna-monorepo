import { describe, expect, it } from 'vitest';
import {
  storefrontAccentSchema,
  storefrontAppearanceSchema,
  storefrontExternalUrlSchema,
  storefrontSocialFieldSchema,
} from '../src/refinements/storefront-appearance';

const codeOf = (r: { success: boolean; error?: { issues: readonly object[] } }) =>
  ((r.error?.issues[0] as { params?: { code?: string } } | undefined)?.params)?.code;

const form = (over: Record<string, unknown> = {}) => ({
  theme: { basePalette: null, accent: '', mode: 'auto', font: 'default' },
  cover: { url: null, alt: '' },
  announcement: null,
  about: '',
  contactVisibility: { phone: false, email: false, address: true, map: true, hours: true },
  social: {},
  links: [],
  featured: { title: '', itemIds: [] },
  surfaces: {
    online: { cover: true, featured: true, quickActions: true },
    table: { cover: false, featured: true, quickActions: true },
  },
  ...over,
});

describe('Settings › Guest pages form rules (GC1): same rules and codes as the API', () => {
  it('canonicalises social links and carries the API code on a refusal', () => {
    expect(storefrontSocialFieldSchema('instagram').parse('@luna')).toBe('https://www.instagram.com/luna/');
    expect(storefrontSocialFieldSchema('whatsapp').parse('98765 43210')).toBe('https://wa.me/919876543210');
    expect(storefrontSocialFieldSchema('x').parse('')).toBeNull();
    expect(codeOf(storefrontSocialFieldSchema('instagram').safeParse('https://instagram.com.evil.io/x'))).toBe(
      'STOREFRONT_LINK_HOST_NOT_ALLOWED',
    );
    expect(codeOf(storefrontSocialFieldSchema('instagram').safeParse('javascript:alert(1)'))).toBe(
      'STOREFRONT_LINK_INVALID',
    );
  });

  it('refuses aggregators and the staff app host for generic links', () => {
    const url = storefrontExternalUrlSchema(['app.luna.in']);
    expect(url.parse('luna.in/menu.pdf')).toBe('https://luna.in/menu.pdf');
    expect(codeOf(url.safeParse('https://www.swiggy.com/x'))).toBe('STOREFRONT_LINK_HOST_NOT_ALLOWED');
    expect(codeOf(url.safeParse('https://app.luna.in/login'))).toBe('STOREFRONT_LINK_HOST_NOT_ALLOWED');
    expect(codeOf(url.safeParse('http://luna.in'))).toBe('STOREFRONT_LINK_INVALID');
  });

  it('normalises the accent and refuses anything but #rrggbb', () => {
    expect(storefrontAccentSchema.parse(' #FFD400 ')).toBe('#ffd400');
    expect(storefrontAccentSchema.parse('')).toBeNull();
    expect(codeOf(storefrontAccentSchema.safeParse('#fff'))).toBe('STOREFRONT_ACCENT_INVALID');
  });

  it('turns the whole form into the normalised body', () => {
    const out = storefrontAppearanceSchema().parse(
      form({
        announcement: { text: ' Live‮ music ', link: '', startsAt: '2026-10-20', endsAt: null, surfaces: ['table', 'online'] },
        about: 'One\r\n\r\n\r\nTwo',
        social: { instagram: '@luna', youtube: '' },
        links: [{ label: ' Menu ', url: 'luna.in/m.pdf', kind: 'menu' }],
        featured: { title: '', itemIds: ['i1'] },
      }),
    );
    expect(out.announcement).toEqual({
      text: 'Live music',
      link: null,
      startsAt: '2026-10-20',
      endsAt: null,
      surfaces: ['online', 'table'],
    });
    expect(out.about).toBe('One\n\nTwo');
    expect(out.social).toEqual({ instagram: 'https://www.instagram.com/luna/' });
    expect(out.links).toEqual([{ label: 'Menu', url: 'https://luna.in/m.pdf', kind: 'menu' }]);
    expect(out.featured).toEqual({ title: null, itemIds: ['i1'] });
    expect(out.theme.accent).toBeNull();
  });

  it('refuses a ninth link (CX1: up to 8), nine dishes, duplicate dishes and an end before the start', () => {
    const s = storefrontAppearanceSchema();
    const link = { label: 'a', url: 'https://a.in', kind: 'other' };
    expect(s.safeParse(form({ links: Array.from({ length: 8 }, () => link) })).success).toBe(true);
    expect(s.safeParse(form({ links: Array.from({ length: 9 }, () => link) })).success).toBe(false);
    expect(s.safeParse(form({ featured: { title: null, itemIds: Array.from({ length: 9 }, (_, i) => `i${i}`) } })).success).toBe(false);
    expect(s.safeParse(form({ featured: { title: null, itemIds: ['a', 'a'] } })).success).toBe(false);
    expect(
      s.safeParse(form({ announcement: { text: 'x', startsAt: '2026-10-20', endsAt: '2026-10-19', surfaces: ['online'] } })).success,
    ).toBe(false);
  });

  it('reads the home block (CX2): a known landing, known actions in page order, no repeats', () => {
    const s = storefrontAppearanceSchema();
    const r = s.safeParse(form({ home: { landing: 'home', hidden: ['directions', 'call', 'call'] } }));
    expect(r.success && r.data.home).toEqual({ landing: 'home', hidden: ['call', 'directions'] });
    expect(s.safeParse(form({ home: { landing: 'lobby', hidden: [] } })).success).toBe(false);
    expect(s.safeParse(form({ home: { landing: 'auto', hidden: ['tip'] } })).success).toBe(false);
    const none = s.safeParse(form());
    expect(none.success && none.data.home).toBeUndefined();
  });

  it('carries the reviews block (CX9)', () => {
    const s = storefrontAppearanceSchema();
    const r = s.safeParse(form({ reviews: { public: true, dishReviews: false } }));
    expect(r.success && r.data.reviews).toEqual({ public: true, dishReviews: false });
    expect(s.safeParse(form({ reviews: { public: 'yes', dishReviews: true } })).success).toBe(false);
  });
});
