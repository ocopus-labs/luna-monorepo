import { describe, expect, it, vi } from 'vitest';
import { deriveAccentTokens, projectStorefront } from '@ocopus/domain';
import {
  fetchStorefrontSettings,
  parseGuestPrivacy,
  parseGuestWeekHours,
  parsePublicStorefront,
  parseStoreConfig,
  parseTableInfo,
  parseTrackedOrder,
  saveStorefrontSettings,
  storefrontSettingsKeys,
  uploadStorefrontCover,
} from '../src';

/** GC1: the `storefront` slice of the public payloads and the settings client. */

const business = {
  description: 'Bistro',
  address: { street: '1 Lane', city: 'Pune', lat: 18.5, lng: 73.8 },
  contact: { phone: '+919800000000' },
  timezone: 'Asia/Kolkata',
  settings: {
    palette: 'ledger',
    storefront: {
      theme: { accent: '#ffd400', mode: 'dark', font: 'serif' },
      announcement: { text: 'Live music', surfaces: ['online'] },
      social: { instagram: '@bistro' },
      links: [{ label: 'Menu', url: 'https://bistro.in/m.pdf', kind: 'menu' }],
      featured: { itemIds: ['i1'] },
    },
  },
};

describe('parsePublicStorefront', () => {
  it('round-trips what the server projects', () => {
    const wire = JSON.parse(
      JSON.stringify(projectStorefront(business, 'online', new Date('2026-10-18T10:00:00Z'), deriveAccentTokens)),
    );
    expect(parsePublicStorefront(wire, 'luna')).toEqual(wire);
  });

  it('reads an older API without the slice as the plain defaults', () => {
    expect(parsePublicStorefront(undefined, 'graphite')).toEqual({
      theme: { mode: 'auto', font: 'default', basePalette: 'graphite', accent: null },
      cover: null,
      announcement: null,
      about: null,
      contact: {},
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

  it('drops non-https links and a malformed accent, and clamps accent numbers', () => {
    const tokens = deriveAccentTokens('#1e3a8a', 'luna')!;
    const p = parsePublicStorefront(
      {
        theme: { mode: 'weird', font: 'comic', basePalette: 'nope', accent: { light: tokens.light, dark: { primary: 'x' } } },
        cover: { url: 'javascript:alert(1)', alt: 'x' },
        announcement: { id: 'a', text: 'Hi', link: 'http://insecure.in' },
        social: [
          { platform: 'instagram', url: 'javascript:alert(1)' },
          { platform: 'zomato', url: 'https://zomato.com/x' },
          { platform: 'x', url: 'https://x.com/bistro' },
        ],
        links: [{ label: 'Bad', url: 'data:text/html,hi' }],
        contact: { website: 'http://bistro.in', map: { lat: 'x', lng: 2 } },
      },
      'stone',
    );
    expect(p.theme).toEqual({ mode: 'auto', font: 'default', basePalette: 'stone', accent: null });
    expect(p.cover).toBeNull();
    expect(p.announcement).toEqual({ id: 'a', text: 'Hi', link: null });
    expect(p.social).toEqual([{ platform: 'x', url: 'https://x.com/bistro' }]);
    expect(p.links).toEqual([]);
    expect(p.contact).toEqual({});

    const clamped = parsePublicStorefront(
      { theme: { accent: { light: { ...tokens.light, primary: { l: 7, c: -1, h: 400 } }, dark: tokens.dark } } },
      'luna',
    );
    expect(clamped.theme.accent?.light.primary).toEqual({ l: 1, c: 0, h: 40 });
  });
});

describe('public payload parsers carry the slice', () => {
  it('online config and QR table info', () => {
    const config = parseStoreConfig({ business: { palette: 'graphite' }, storefront: { theme: { mode: 'light' } } });
    expect(config.storefront.theme).toMatchObject({ mode: 'light', basePalette: 'graphite' });
    const table = parseTableInfo({ business: { palette: 'stone' } });
    expect(table.storefront.cover).toBeNull();
    expect(table.storefront.theme.basePalette).toBe('stone');
  });

  it('the tracker keeps theme, social and languages; the privacy notice keeps the theme', () => {
    const tracked = parseTrackedOrder({
      order: {},
      business: { palette: 'ledger' },
      storefront: { theme: { font: 'rounded' }, social: [{ platform: 'instagram', url: 'https://www.instagram.com/b/' }] },
    });
    expect(Object.keys(tracked.storefront)).toEqual(['theme', 'social', 'languages']);
    expect(tracked.storefront.theme).toMatchObject({ font: 'rounded', basePalette: 'ledger' });
    const notice = parseGuestPrivacy({ storefront: { theme: { mode: 'dark' } } });
    expect(notice.storefront.theme.mode).toBe('dark');
  });
});

describe('storefront settings client', () => {
  it('GETs and PUTs the business-scoped route', async () => {
    const GET = vi.fn().mockResolvedValue({ data: { version: 1 }, response: { ok: true } });
    const PUT = vi.fn().mockResolvedValue({ data: { version: 2 }, response: { ok: true } });
    const client = { kind: 'staff', api: { GET, PUT } } as never;
    await fetchStorefrontSettings(client, 'b-1');
    expect(GET).toHaveBeenCalledWith('/api/v1/business/{businessId}/storefront/settings', {
      params: { path: { businessId: 'b-1' } },
    });
    await saveStorefrontSettings(client, 'b-1', { expectedVersion: 1, about: 'Hi' });
    expect(PUT).toHaveBeenCalledWith('/api/v1/business/{businessId}/storefront/settings', {
      params: { path: { businessId: 'b-1' } },
      body: { expectedVersion: 1, about: 'Hi' },
    });
    expect(storefrontSettingsKeys.settings('b-1')).toEqual(['biz', 'b-1', 'storefront-settings']);
  });

  it('uploads a cover to the business-scoped route as multipart', async () => {
    const POST = vi.fn().mockResolvedValue({ data: { url: 'https://res.cloudinary.com/x/c.webp' }, response: { ok: true } });
    const client = { kind: 'staff', api: { POST } } as never;
    const url = await uploadStorefrontCover(client, 'b-1', new Blob(['x'], { type: 'image/webp' }));
    expect(url).toBe('https://res.cloudinary.com/x/c.webp');
    const [path, init] = POST.mock.calls[0];
    expect(path).toBe('/api/v1/business/{businessId}/storefront/cover');
    expect(init.params).toEqual({ path: { businessId: 'b-1' } });
    expect(init.body).toBeInstanceOf(FormData);
  });
});

describe('GC2: what the guest pages render from', () => {
  it('reads configured / recommended, defaulting to an untouched business', () => {
    const configured = parsePublicStorefront(projectStorefront(business, 'online', new Date(), () => null), 'luna');
    expect(configured.configured).toBe(true);
    expect(configured.recommended).toBe(true);
    const older = parsePublicStorefront({}, 'luna');
    expect(older.configured).toBe(false);
    expect(older.recommended).toBe(true);
    const hidden = parsePublicStorefront({ recommended: false, configured: true }, 'luna');
    expect(hidden.recommended).toBe(false);
  });

  it('parses opening hours Monday first, either key case, bad times as closed', () => {
    const week = parseGuestWeekHours({
      monday: { open: '11:00', close: '23:00' },
      Tuesday: { open: '11:00', close: '23:00', isClosed: true },
      Wednesday: { open: '25:00', close: '23:00' },
      THURSDAY: { open: '10:00', close: '22:00' },
      friday: { open: '09:00', close: '09:00' },
    });
    expect(week?.[3]).toEqual({ day: 'Thursday', open: '10:00', close: '22:00' });
    expect(week?.[4]).toEqual({ day: 'Friday', open: null, close: null });
    expect(week).toHaveLength(7);
    expect(week?.[0]).toEqual({ day: 'Monday', open: '11:00', close: '23:00' });
    expect(week?.[1]).toEqual({ day: 'Tuesday', open: null, close: null });
    expect(week?.[2]).toEqual({ day: 'Wednesday', open: null, close: null });
    expect(week?.[6]).toEqual({ day: 'Sunday', open: null, close: null });
    expect(parseGuestWeekHours(null)).toBeNull();
    expect(parseGuestWeekHours({ Funday: {} })).toBeNull();
  });

  it('carries hours on the online config and (when sent) the table info, with its time zone', () => {
    const hours = { Monday: { open: '09:00', close: '17:00' } };
    expect(parseStoreConfig({ businessHours: hours }).hours?.[0]).toEqual({
      day: 'Monday',
      open: '09:00',
      close: '17:00',
    });
    expect(parseStoreConfig({}).hours).toBeNull();
    const info = parseTableInfo({ business: {}, businessHours: hours, timezone: 'Asia/Dubai' });
    expect(info.hours?.[0]?.open).toBe('09:00');
    expect(info.business.timezone).toBe('Asia/Dubai');
    expect(parseTableInfo({ business: {} }).hours).toBeNull();
  });
});
