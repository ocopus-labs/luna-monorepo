import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STOREFRONT_SETTINGS,
  SETTINGS_SECTIONS,
  STOREFRONT_BASIC_PLAN,
  STOREFRONT_BLOCKED_LINK_HOSTS,
  STOREFRONT_EDITOR_ROLES,
  STOREFRONT_PLAN_POLICY,
  STOREFRONT_THEMED_KEYS,
  USER_ROLES,
  announcementId,
  cleanGuestText,
  getFeatureBySlug,
  normaliseExternalUrl,
  normaliseSocialLink,
  projectStorefront,
  resolveStorefrontSettings,
  storefrontCoverFolder,
  storefrontCoverPublicId,
  storefrontToday,
  type SocialPlatform,
  storefrontMapPoint,
} from '../src/index';

const ok = (url: string) => ({ ok: true, url });
const invalid = { ok: false, code: 'STOREFRONT_LINK_INVALID' };
const host = { ok: false, code: 'STOREFRONT_LINK_HOST_NOT_ALLOWED' };

describe('decisions (one constant each)', () => {
  it('owners and managers edit; staff and accountants do not', () => {
    expect([...STOREFRONT_EDITOR_ROLES]).toEqual([
      USER_ROLES.SUPER_ADMIN,
      USER_ROLES.FRANCHISE_OWNER,
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.MANAGER,
    ]);
  });

  it('no route-level plan gate; theme and "Powered by" removal are real registry slugs', () => {
    expect(STOREFRONT_PLAN_POLICY.requiredFeature).toBeNull();
    // Pricing v3: removing the mark is the `white-label` plan feature (PRO).
    expect(STOREFRONT_PLAN_POLICY).not.toHaveProperty('poweredByRemovable');
    expect(getFeatureBySlug(STOREFRONT_PLAN_POLICY.poweredByRemovalFeature)).toBeDefined();
  });

  it('storefront is a versioned settings section', () => {
    expect(SETTINGS_SECTIONS).toContain('storefront');
  });
});

describe('cleanGuestText', () => {
  it('strips bidi overrides, isolates and controls', () => {
    expect(cleanGuestText('evil‮gnp.exe')).toBe('evilgnp.exe');
    expect(cleanGuestText('a⁦b⁩c‏d\u0007e﻿')).toBe('abcde');
    expect(cleanGuestText('  Live music\u0000 Fri 8 pm  ')).toBe('Live music Fri 8 pm');
  });

  it('keeps ZWJ/ZWNJ (Devanagari, emoji) and folds newlines unless multiline', () => {
    expect(cleanGuestText('क्‍ष')).toBe('क्‍ष');
    expect(cleanGuestText('one\ntwo\r\nthree')).toBe('one two three');
    expect(cleanGuestText('one\n\n\n\ntwo\r\n  three  ', { multiline: true })).toBe('one\n\ntwo\nthree');
  });

  it('is empty for non-strings', () => {
    expect(cleanGuestText(null)).toBe('');
    expect(cleanGuestText(5)).toBe('');
  });
});

describe('normaliseSocialLink', () => {
  const table: [SocialPlatform, string, unknown][] = [
    // Instagram
    ['instagram', '@luna.cafe', ok('https://www.instagram.com/luna.cafe/')],
    ['instagram', 'luna_cafe', ok('https://www.instagram.com/luna_cafe/')],
    ['instagram', 'instagram.com/luna_cafe', ok('https://www.instagram.com/luna_cafe/')],
    ['instagram', 'http://www.instagram.com/luna_cafe/?igsh=abc#x', ok('https://www.instagram.com/luna_cafe/')],
    ['instagram', 'https://instagram.com.evil.io/luna', host],
    ['instagram', 'https://evilinstagram.com/luna', host],
    ['instagram', 'https://www.instagram.com/p/C0abc/', invalid],
    ['instagram', 'https://user:pw@instagram.com/luna', invalid],
    ['instagram', 'https://instagram.com:8443/luna', invalid],
    ['instagram', 'javascript:alert(1)', invalid],
    ['instagram', 'instagram.com', invalid],
    // Facebook
    ['facebook', 'facebook.com/LunaCafe', ok('https://www.facebook.com/LunaCafe')],
    ['facebook', 'https://fb.com/LunaCafe', ok('https://www.facebook.com/LunaCafe')],
    ['facebook', 'https://m.facebook.com/profile.php?id=1000123456', ok('https://www.facebook.com/profile.php?id=1000123456')],
    ['facebook', 'https://facebook.com/sharer/sharer.php?u=x', invalid],
    ['facebook', 'https://facebook.co/LunaCafe', host],
    // WhatsApp
    ['whatsapp', '98765 43210', ok('https://wa.me/919876543210')],
    ['whatsapp', '+91 98765-43210', ok('https://wa.me/919876543210')],
    ['whatsapp', '+1 (415) 555-0100', ok('https://wa.me/14155550100')],
    ['whatsapp', 'https://wa.me/919876543210', ok('https://wa.me/919876543210')],
    ['whatsapp', 'https://api.whatsapp.com/send?phone=919876543210&text=hi', ok('https://wa.me/919876543210')],
    ['whatsapp', 'https://wa.me@evil.io/919876543210', invalid],
    ['whatsapp', 'https://wa.me.evil.io/919876543210', host],
    ['whatsapp', '12345', invalid],
    // Google reviews
    ['googleReviews', 'https://g.page/r/CabcDEF/review', ok('https://g.page/r/CabcDEF/review')],
    ['googleReviews', 'maps.app.goo.gl/AbC123', ok('https://maps.app.goo.gl/AbC123')],
    ['googleReviews', 'https://www.google.com/maps/place/Luna/@18.5,73.8,17z', ok('https://www.google.com/maps/place/Luna/@18.5,73.8,17z')],
    [
      'googleReviews',
      'https://search.google.com/local/writereview?placeid=ChIJabc',
      ok('https://search.google.com/local/writereview?placeid=ChIJabc'),
    ],
    ['googleReviews', 'https://www.google.com/search?q=luna', host],
    ['googleReviews', 'https://google.com.evil.io/maps/x', host],
    // X
    ['x', '@luna_cafe', ok('https://x.com/luna_cafe')],
    ['x', 'https://twitter.com/luna_cafe', ok('https://x.com/luna_cafe')],
    ['x', 'https://x.com/intent/tweet', invalid],
    // YouTube
    ['youtube', '@lunacafe', ok('https://www.youtube.com/@lunacafe')],
    ['youtube', 'youtube.com/@lunacafe', ok('https://www.youtube.com/@lunacafe')],
    ['youtube', 'https://www.youtube.com/channel/UC123abc', ok('https://www.youtube.com/channel/UC123abc')],
    ['youtube', 'https://youtu.be/abc', host],
    ['youtube', 'https://www.youtube.com/watch?v=abc', invalid],
    // Aggregators are never a social host
    ['instagram', 'https://www.zomato.com/pune/luna', host],
  ];
  it.each(table)('%s %s', (platform, input, expected) => {
    expect(normaliseSocialLink(platform, input)).toEqual(expected);
  });

  it('refuses an overlong URL and bidi tricks', () => {
    expect(normaliseSocialLink('instagram', `https://instagram.com/${'a'.repeat(600)}`)).toEqual(invalid);
    expect(normaliseSocialLink('instagram', '@luna‮cafe')).toEqual(ok('https://www.instagram.com/lunacafe/'));
  });
});

describe('normaliseExternalUrl', () => {
  it('accepts a public https URL, scheme optional, and stores the parsed form', () => {
    expect(normaliseExternalUrl('example.org/menu.pdf')).toEqual(ok('https://example.org/menu.pdf'));
    expect(normaliseExternalUrl('https://Drive.Google.com/file/d/1/view#frag')).toEqual(
      ok('https://drive.google.com/file/d/1/view'),
    );
  });

  it('shows an IDN host as punycode, so look-alikes are visible', () => {
    expect(normaliseExternalUrl('https://exämple.com/a')).toEqual(ok('https://xn--exmple-cua.com/a'));
  });

  it.each([
    'http://example.org',
    'javascript:alert(1)',
    'data:text/html,hi',
    'blob:https://x.org/1',
    'ftp://example.org',
    'https://user@example.org',
    'https://example.org:8080/a',
    'https://127.0.0.1/a',
    'https://[::1]/a',
    'https://localhost/a',
    'https://intranet/a',
    'https://printer.local/a',
    'https://exa mple.org',
    '',
  ])('refuses %s', (input) => {
    expect(normaliseExternalUrl(input)).toEqual(invalid);
  });

  it('refuses aggregator hosts and their subdomains (decision Q3)', () => {
    expect(STOREFRONT_BLOCKED_LINK_HOSTS).toEqual(expect.arrayContaining(['zomato.com', 'swiggy.com']));
    for (const u of ['https://www.zomato.com/pune/luna', 'https://swiggy.com/restaurants/luna', 'https://zoma.to/r/1']) {
      expect(normaliseExternalUrl(u)).toEqual(host);
    }
  });

  it("refuses the caller's own app hosts", () => {
    expect(normaliseExternalUrl('https://app.example.in/x/y', { blockedHosts: ['app.example.in'] })).toEqual(host);
    expect(normaliseExternalUrl('https://example.in/x', { blockedHosts: ['app.example.in'] })).toEqual(
      ok('https://example.in/x'),
    );
  });

  it('refuses an overlong URL', () => {
    expect(normaliseExternalUrl(`https://example.org/${'a'.repeat(500)}`)).toEqual(invalid);
  });
});

describe('storefrontCoverPublicId', () => {
  const good = 'https://res.cloudinary.com/luna/image/upload/v1760000000/storefront-covers/biz-1/abc_123.jpg';
  it("accepts only our versioned URL in the business's own storefront-covers folder", () => {
    expect(storefrontCoverPublicId(good)).toBe('storefront-covers/biz-1/abc_123');
    expect(storefrontCoverPublicId(good, 'luna', 'biz-1')).toBe('storefront-covers/biz-1/abc_123');
    expect(storefrontCoverFolder('biz-1')).toBe('storefront-covers/biz-1');
    expect(() => storefrontCoverFolder('../x')).toThrow();
  });
  it.each([
    [good, 'other', 'biz-1'],
    [good, 'luna', 'biz-2'],
    ['https://res.cloudinary.com/luna/image/upload/v1/storefront-covers/abc.jpg', 'luna', null],
    ['https://res.cloudinary.com/luna/image/upload/v1/catalog-images/biz-1/abc.jpg', 'luna', null],
    ['https://res.cloudinary.com/luna/image/upload/w_100/v1/storefront-covers/biz-1/abc.jpg', 'luna', null],
    ['https://res.cloudinary.com/luna/image/upload/storefront-covers/biz-1/abc.jpg', 'luna', null],
    ['https://evil.io/luna/image/upload/v1/storefront-covers/biz-1/abc.jpg', 'luna', null],
    ['https://res.cloudinary.com/luna/image/upload/v1/storefront-covers/biz-1/abc.svg', 'luna', null],
    ['https://res.cloudinary.com/luna/image/upload/v1/storefront-covers/biz-1/abc.jpg?x=1', 'luna', null],
    ['https://res.cloudinary.com/luna/image/upload/v1/storefront-covers/../biz-1/abc.jpg', 'luna', null],
  ])('refuses %s (cloud %s, business %s)', (url, cloud, biz) => {
    expect(storefrontCoverPublicId(url, cloud, biz)).toBeNull();
  });
});

describe('resolveStorefrontSettings', () => {
  it('returns the defaults for garbage', () => {
    for (const raw of [undefined, null, 42, 'x', [], { theme: 'no', cover: 5, links: 'x', surfaces: [] }]) {
      expect(resolveStorefrontSettings(raw)).toEqual(DEFAULT_STOREFRONT_SETTINGS);
    }
  });

  it('keeps valid fields and drops bad ones field by field', () => {
    const s = resolveStorefrontSettings({
      theme: { basePalette: 'ledger', accent: '#FFD400', mode: 'dark', font: 'comic' },
      cover: { url: 'https://evil.io/x.jpg', alt: 'x' },
      announcement: { text: '  Live music‮ Fri  ', link: 'javascript:x', startsAt: '2026-02-30', surfaces: ['table', 'x'] },
      social: { instagram: 'https://www.instagram.com/luna/', zomato: 'https://zomato.com/x', x: 'not a handle!' },
      links: [
        { label: 'Menu', url: 'https://example.org/m.pdf', kind: 'menu' },
        { label: '', url: 'https://example.org' },
        { label: 'Swiggy', url: 'https://swiggy.com/x' },
        { label: 'B', url: 'https://example.org/b', kind: 'weird' },
        { label: 'C', url: 'https://example.org/c' },
        { label: 'D', url: 'https://example.org/d' },
      ],
      featured: { itemIds: ['a', 'a', 'b', 7, ''] },
      surfaces: { table: { cover: true } },
    });
    expect(s.theme).toEqual({ basePalette: 'ledger', accent: '#ffd400', mode: 'dark', font: 'default' });
    expect(s.cover).toEqual({ url: null, alt: '' });
    expect(s.announcement).toEqual({
      text: 'Live music Fri',
      link: null,
      startsAt: null,
      endsAt: null,
      surfaces: ['table'],
    });
    expect(s.social).toEqual({ instagram: 'https://www.instagram.com/luna/' });
    expect(s.links.map((l) => [l.label, l.kind])).toEqual([
      ['Menu', 'menu'],
      ['B', 'other'],
      ['C', 'other'],
      ['D', 'other'],
    ]);
    expect(s.featured.itemIds).toEqual(['a', 'b']);
    expect(s.surfaces.table).toEqual({ cover: true, featured: true, quickActions: true });
  });
});

describe('projectStorefront', () => {
  const now = new Date('2026-10-18T20:00:00Z'); // 19 Oct 01:30 in Kolkata
  const noAccent = () => null;
  const business = (storefront: unknown = undefined) => ({
    description: 'Neighbourhood bistro',
    address: { street: '12 MG Road', city: 'Pune', state: 'MH', postalCode: '411001', lat: 18.52, lng: 73.85 },
    contact: { phone: '+919876543210', email: 'hi@lunacafe.in', website: 'https://lunacafe.in' },
    timezone: 'Asia/Kolkata',
    settings: { palette: 'graphite', ...(storefront === undefined ? {} : { storefront }) },
  });

  it('defaults: business palette, no cover/announcement, address + map on, phone + email off', () => {
    const p = projectStorefront(business(), 'online', now, noAccent);
    expect(p).toEqual({
      theme: { mode: 'auto', font: 'default', basePalette: 'graphite', accent: null },
      cover: null,
      announcement: null,
      about: 'Neighbourhood bistro',
      contact: {
        website: 'https://lunacafe.in/',
        address: '12 MG Road, Pune, MH 411001',
        map: { lat: 18.52, lng: 73.85 },
      },
      showHours: true,
      social: [],
      links: [],
      featured: null,
      recommended: true,
      quickActions: true,
      poweredBy: true,
      configured: false,
      languages: { offered: ['en'], default: 'en' },
    });
  });

  it('applies per-surface toggles: the QR page hides the cover by default', () => {
    const cover = 'https://res.cloudinary.com/luna/image/upload/v1/storefront-covers/r-1/c.jpg';
    const sf = { cover: { url: cover, alt: 'Terrace' }, featured: { itemIds: ['i1'] }, surfaces: { table: { quickActions: false } } };
    const online = projectStorefront(business(sf), 'online', now, noAccent);
    const table = projectStorefront(business(sf), 'table', now, noAccent);
    expect(online.cover).toEqual({ url: cover, alt: 'Terrace' });
    expect(table.cover).toBeNull();
    expect(online.featured).toEqual({ title: null, itemIds: ['i1'] });
    expect(table.quickActions).toBe(false);
  });

  it("evaluates the announcement window on the outlet's clock", () => {
    // 20:00 UTC on the 18th is already the 19th in Kolkata.
    expect(storefrontToday(now, 'Asia/Kolkata')).toBe('2026-10-19');
    expect(storefrontToday(now, 'Not/AZone')).toBe('2026-10-18');
    const ann = (startsAt: string | null, endsAt: string | null, surfaces = ['online', 'table']) => ({
      announcement: { text: 'Live music', startsAt, endsAt, surfaces },
    });
    const at = (sf: unknown, surface: 'online' | 'table' = 'online') =>
      projectStorefront(business(sf), surface, now, noAccent).announcement;
    expect(at(ann('2026-10-19', '2026-10-19'))).toEqual({ id: announcementId('Live music', null), text: 'Live music', link: null });
    expect(at(ann('2026-10-20', null))).toBeNull();
    expect(at(ann(null, '2026-10-18'))).toBeNull();
    expect(at(ann(null, null, ['online']), 'table')).toBeNull();
  });

  it('includes only toggled-on contact fields and the owner about text', () => {
    const p = projectStorefront(
      business({ about: 'Since 1999.\n\nWood-fired.', contactVisibility: { phone: true, email: true, address: false, map: false } }),
      'table',
      now,
      noAccent,
    );
    expect(p.about).toBe('Since 1999.\n\nWood-fired.');
    expect(p.contact).toEqual({ phone: '+919876543210', email: 'hi@lunacafe.in', website: 'https://lunacafe.in/' });
  });

  it('asks for accent tokens on the resolved base and passes them through', () => {
    const calls: [string, string][] = [];
    const tokens = { light: {}, dark: {} } as never;
    const p = projectStorefront(business({ theme: { accent: '#ffd400' } }), 'online', now, (hex, base) => {
      calls.push([hex, base]);
      return tokens;
    });
    expect(calls).toEqual([['#ffd400', 'graphite']]);
    expect(p.theme.accent).toBe(tokens);
  });

  it('orders social links by platform and keeps canonical URLs', () => {
    const p = projectStorefront(
      business({ social: { youtube: '@lunacafe', instagram: 'https://www.instagram.com/luna/' } }),
      'online',
      now,
      noAccent,
    );
    expect(p.social).toEqual([
      { platform: 'instagram', url: 'https://www.instagram.com/luna/' },
      { platform: 'youtube', url: 'https://www.youtube.com/@lunacafe' },
    ]);
  });
});

describe('storefrontMapPoint (GC2)', () => {
  it('reads the pin the business service stores (`coordinates`) and the older top-level form', () => {
    expect(storefrontMapPoint({ street: 'x', coordinates: { lat: 18.5, lng: 73.8 } })).toEqual({ lat: 18.5, lng: 73.8 });
    expect(storefrontMapPoint({ lat: 18.5, lng: 73.8 })).toEqual({ lat: 18.5, lng: 73.8 });
    expect(storefrontMapPoint({ coordinates: null })).toBeNull();
    expect(storefrontMapPoint({ coordinates: { lat: 95, lng: 0 } })).toBeNull();
    expect(storefrontMapPoint(null)).toBeNull();
  });

  it('puts a `coordinates` pin on the public slice when the map is shown', () => {
    const p = projectStorefront(
      { address: { street: '1 Lane', city: 'Pune', coordinates: { lat: 18.5, lng: 73.8 } }, settings: { storefront: {} } },
      'online',
      new Date(),
      () => null,
    );
    expect(p.contact.map).toEqual({ lat: 18.5, lng: 73.8 });
    expect(p.configured).toBe(true);
    expect(p.recommended).toBe(true);
  });

  it('marks an untouched business as not configured, and the featured switch as recommended: false', () => {
    expect(projectStorefront({ settings: {} }, 'online', new Date(), () => null).configured).toBe(false);
    const off = projectStorefront(
      { settings: { storefront: { surfaces: { table: { cover: false, featured: false, quickActions: true } } } } },
      'table',
      new Date(),
      () => null,
    );
    expect(off.recommended).toBe(false);
    expect(off.featured).toBeNull();
  });
});

describe('pricing v3 §3.5–3.6: what the plan lets the guest page show', () => {
  const now = new Date('2026-10-18T06:00:00Z');
  const noAccent = () => null;
  const styled = {
    description: 'Bistro',
    timezone: 'Asia/Kolkata',
    contact: { phone: '+919876543210' },
    settings: {
      palette: 'graphite',
      storefront: {
        theme: { basePalette: 'stone', mode: 'dark', font: 'serif' },
        cover: { url: null },
        announcement: { text: 'Diwali thali', surfaces: ['online', 'table'] },
        featured: { title: 'Top', itemIds: ['i1'] },
        links: [{ label: 'Menu PDF', url: 'https://cafe.in/menu.pdf', kind: 'menu' }],
        social: { instagram: 'https://instagram.com/bistro' },
        contactVisibility: { phone: true },
        about: 'Our story',
        poweredBy: false,
      },
    },
  };

  it('basic identity only without guest-page-themes; saved identity still shows', () => {
    const p = projectStorefront(styled, 'online', now, noAccent, STOREFRONT_BASIC_PLAN);
    expect(p.theme).toEqual({ mode: 'auto', font: 'default', basePalette: 'graphite', accent: null });
    expect(p.announcement).toBeNull();
    expect(p.featured).toBeNull();
    expect(p.links).toEqual([]);
    // Identity is on every plan.
    expect(p.about).toBe('Our story');
    expect(p.contact.phone).toBe('+919876543210');
    expect(p.social).toEqual([{ platform: 'instagram', url: 'https://www.instagram.com/bistro/' }]);
    // The mark stays below white-label, whatever the owner chose.
    expect(p.poweredBy).toBe(true);
  });

  it('everything with themes; the owner hides the mark only with white-label', () => {
    const starter = projectStorefront(styled, 'online', now, noAccent, {
      themes: true,
      poweredByRemovable: false,
    });
    expect(starter.theme).toMatchObject({ mode: 'dark', font: 'serif', basePalette: 'stone' });
    expect(starter.announcement?.text).toBe('Diwali thali');
    expect(starter.links).toHaveLength(1);
    expect(starter.poweredBy).toBe(true);
    const pro = projectStorefront(styled, 'online', now, noAccent, {
      themes: true,
      poweredByRemovable: true,
    });
    expect(pro.poweredBy).toBe(false);
  });

  it('the mark shows on Pro until the owner switches it off (default on)', () => {
    const p = projectStorefront(
      { ...styled, settings: { storefront: { about: 'x' } } },
      'online',
      now,
      noAccent,
      { themes: true, poweredByRemovable: true },
    );
    expect(p.poweredBy).toBe(true);
    expect(DEFAULT_STOREFRONT_SETTINGS.poweredBy).toBe(true);
  });

  it('the policy names the features', () => {
    expect(getFeatureBySlug(STOREFRONT_PLAN_POLICY.themesFeature)?.minimumTier).toBe('STARTER');
    expect(getFeatureBySlug(STOREFRONT_PLAN_POLICY.poweredByRemovalFeature)?.minimumTier).toBe('PRO');
    expect([...STOREFRONT_THEMED_KEYS]).toEqual(['theme', 'announcement', 'featured', 'links']);
  });
});
