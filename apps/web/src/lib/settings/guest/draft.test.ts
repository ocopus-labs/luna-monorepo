import { describe, expect, it } from 'vitest';
import type { StorefrontSettingsView } from '@ocopus/client-core';
import { DEFAULT_STOREFRONT_SETTINGS } from '@ocopus/domain/browser';
import {
  accentReadout,
  announcementWindow,
  externalPreview,
  guestBase,
  guestFieldOf,
  parseGuestDraft,
  previewStorefront,
  socialPreview,
  staffHosts,
  toGuestDraft,
  type GuestDraft,
  type GuestSources,
} from './draft';

const view = (settings: Partial<StorefrontSettingsView['settings']> = {}): StorefrontSettingsView =>
  ({
    settings: { ...structuredClone(DEFAULT_STOREFRONT_SETTINGS), ...settings },
    version: 3,
    derived: { basePalette: 'luna', accent: null, accentFallback: false, warnings: [] },
    sources: {
      logo: null,
      description: 'A family kitchen.',
      address: '14 MG Road, Pune',
      hasMapPin: true,
      contact: { phone: '+91 98765 43210', email: 'hi@example.in', website: 'https://example.in' },
      hoursConfigured: true,
    },
    policy: { poweredBy: true, poweredByRemovable: false },
  }) as unknown as StorefrontSettingsView;

const sources: GuestSources = {
  description: 'A family kitchen.',
  address: '14 MG Road, Pune',
  hasMapPin: true,
  contact: { phone: '+91 98765 43210', email: 'hi@example.in', website: 'https://example.in' },
};

const draft = (patch: (d: GuestDraft) => void = () => undefined): GuestDraft => {
  const d = toGuestDraft(view());
  patch(d);
  return d;
};

describe('toGuestDraft / parseGuestDraft', () => {
  it('carries the home block (CX2): landing and hidden actions, defaulting to auto', () => {
    expect(draft().home).toEqual({ landing: 'auto', hidden: [] });
    const { body } = parseGuestDraft(
      draft((d) => {
        d.home = { landing: 'home', hidden: ['directions', 'call'] };
      }),
    );
    expect(body?.home).toEqual({ landing: 'home', hidden: ['call', 'directions'] });
    const saved = toGuestDraft(view({ home: { landing: 'order', hidden: ['menu'] } }));
    expect(saved.home).toEqual({ landing: 'order', hidden: ['menu'] });
  });

  it('carries the reviews block (CX9): public off and dish ratings on by default', () => {
    expect(draft().reviews).toEqual({ public: false, dishReviews: true });
    const { body } = parseGuestDraft(
      draft((d) => {
        d.reviews = { public: true, dishReviews: false };
      }),
    );
    expect(body?.reviews).toEqual({ public: true, dishReviews: false });
    const saved = toGuestDraft(view({ reviews: { public: true, dishReviews: true } }));
    expect(saved.reviews).toEqual({ public: true, dishReviews: true });
  });

  it('round-trips the defaults into the body the API stores', () => {
    const { body, errors } = parseGuestDraft(draft());
    expect(errors).toEqual({});
    expect(body).toMatchObject({
      theme: { basePalette: null, accent: null, mode: 'auto', font: 'default' },
      cover: { url: null, alt: '' },
      announcement: null,
      about: null,
      social: {},
      links: [],
      featured: { title: null, itemIds: [] },
      surfaces: { table: { cover: false } },
    });
  });

  it('reads a saved section into form fields', () => {
    const d = toGuestDraft(
      view({
        theme: { basePalette: 'stone', accent: '#c2410c', mode: 'dark', font: 'serif' },
        social: { instagram: 'https://www.instagram.com/rasoi/' },
        links: [{ label: 'Menu', url: 'https://rasoi.in/menu.pdf', kind: 'menu' }],
      }),
    );
    expect(d.version).toBe(3);
    expect(d.base).toBe('stone');
    expect(d.customAccent).toBe(true);
    expect(d.social.instagram).toBe('https://www.instagram.com/rasoi/');
    expect(d.social.x).toBe('');
    expect(d.links[0]).toMatchObject({ label: 'Menu', kind: 'menu' });
    expect(d.links[0]!.key).toMatch(/^l\d+$/);
  });

  it('normalises links, text and the accent like the API', () => {
    const { body, errors } = parseGuestDraft(
      draft((d) => {
        d.customAccent = true;
        d.accent = ' #C2410C ';
        d.social.instagram = '@rasoi';
        d.social.whatsapp = '98765 43210';
        d.links.push({ key: 'k', label: '  Full menu ', url: 'https://rasoi.in/menu.pdf', kind: 'menu' });
        d.announcement.text = 'Live music‮ Friday';
        d.about = '  Slow-cooked dals  ';
      }),
    );
    expect(errors).toEqual({});
    expect(body?.theme?.accent).toBe('#c2410c');
    expect(body?.social).toEqual({
      instagram: 'https://www.instagram.com/rasoi/',
      whatsapp: 'https://wa.me/919876543210',
    });
    expect(body?.links).toEqual([{ label: 'Full menu', url: 'https://rasoi.in/menu.pdf', kind: 'menu' }]);
    expect(body?.announcement?.text).toBe('Live music Friday');
    expect(body?.about).toBe('Slow-cooked dals');
  });

  it('sends no accent while "Use my own colour" is off', () => {
    const { body } = parseGuestDraft(draft((d) => ((d.customAccent = false), (d.accent = '#123456'))));
    expect(body?.theme?.accent).toBeNull();
  });

  it('gives each bad field the API error code', () => {
    const { body, errors } = parseGuestDraft(
      draft((d) => {
        d.customAccent = true;
        d.accent = 'orange';
        d.social.instagram = 'instagram.com.evil.io/rasoi';
        d.social.facebook = 'javascript:alert(1)';
        d.links.push({ key: 'a', label: '', url: 'http://rasoi.in', kind: 'other' });
        d.links.push({ key: 'b', label: 'Zomato', url: 'https://www.zomato.com/pune/rasoi', kind: 'other' });
        d.announcement.text = 'Hi';
        d.announcement.startsAt = '2026-10-20';
        d.announcement.endsAt = '2026-10-10';
      }),
    );
    expect(body).toBeNull();
    expect(errors.accent).toEqual({ code: 'STOREFRONT_ACCENT_INVALID', kind: 'code' });
    expect(errors['social.instagram']?.code).toBe('STOREFRONT_LINK_HOST_NOT_ALLOWED');
    expect(errors['social.facebook']?.code).toMatch(/^STOREFRONT_LINK_/);
    expect(errors['links.0.label']).toEqual({ code: null, kind: 'label' });
    expect(errors['links.0.url']?.code).toBe('STOREFRONT_LINK_INVALID');
    expect(errors['links.1.url']?.code).toBe('STOREFRONT_LINK_HOST_NOT_ALLOWED');
    expect(errors['announcement.endsAt']).toEqual({ code: null, kind: 'dates' });
  });

  it('refuses links to the staff app itself', () => {
    const d = draft((x) => x.links.push({ key: 'a', label: 'Staff', url: 'https://app.lunapos.in/x', kind: 'other' }));
    expect(parseGuestDraft(d, ['app.lunapos.in']).errors['links.0.url']?.code).toMatch(/^STOREFRONT_LINK_/);
    expect(parseGuestDraft(d).errors).toEqual({});
  });
});

describe('field mapping', () => {
  it('maps API and schema paths onto form fields', () => {
    expect(guestFieldOf('theme.accent')).toBe('accent');
    expect(guestFieldOf('social.youtube')).toBe('social.youtube');
    expect(guestFieldOf('links.2.url')).toBe('links.2.url');
    expect(guestFieldOf('announcement.link')).toBe('announcement.link');
    expect(guestFieldOf('cover.url')).toBe('cover');
    expect(guestFieldOf('featured.itemIds')).toBe('featured');
  });

  it('blocks only real hostnames of the staff app', () => {
    expect(staffHosts('app.lunapos.in')).toEqual(['app.lunapos.in']);
    expect(staffHosts('localhost')).toEqual([]);
    expect(staffHosts('127.0.0.1')).toEqual([]);
  });
});

describe('link previews as the owner types', () => {
  it('shows the canonical URL or the error code', () => {
    expect(socialPreview('instagram', '')).toEqual({ state: 'empty' });
    expect(socialPreview('instagram', 'instagram.com/rasoi')).toEqual({
      state: 'ok',
      url: 'https://www.instagram.com/rasoi/',
    });
    expect(socialPreview('x', 'twitter.com/rasoi')).toEqual({ state: 'ok', url: 'https://x.com/rasoi' });
    expect(externalPreview('rasoi.in/book').state).toBe('ok');
    expect(externalPreview('http://rasoi.in')).toEqual({ state: 'error', code: 'STOREFRONT_LINK_INVALID' });
  });
});

describe('accent readout', () => {
  it('passes a deep colour as is', () => {
    const r = accentReadout('#1e40af', 'luna');
    expect(r).toMatchObject({ invalid: false, fallback: false });
  });
  it('says the link shade is adjusted for a pale colour', () => {
    expect(accentReadout('#ffd400', 'luna')).toMatchObject({ fallback: false, inkAdjusted: true });
  });
  it('warns near the status colours and flags bad input', () => {
    expect(accentReadout('#dc2626', 'luna').warnings).toContain('accent_near_status');
    expect(accentReadout('#12', 'luna').invalid).toBe(true);
  });
});

describe('guest base and announcement window', () => {
  it('uses the business palette for "Same as the app"', () => {
    expect(guestBase(draft(), 'ledger')).toBe('ledger');
    expect(guestBase(draft((d) => (d.base = 'stone')), 'ledger')).toBe('stone');
    expect(guestBase(draft(), 'nonsense')).toBe('luna');
  });
  it('says when the announcement shows', () => {
    const a = (startsAt = '', endsAt = '') => ({ text: 'Hi', link: '', startsAt, endsAt, surfaces: [] });
    expect(announcementWindow({ ...a(), text: ' ' }, '2026-10-18')).toBe('none');
    expect(announcementWindow(a(), '2026-10-18')).toBe('now');
    expect(announcementWindow(a('2026-10-20'), '2026-10-18')).toBe('scheduled');
    expect(announcementWindow(a('', '2026-10-17'), '2026-10-18')).toBe('ended');
    expect(announcementWindow(a('2026-10-18', '2026-10-18'), '2026-10-18')).toBe('now');
  });
});

describe('previewStorefront', () => {
  it('projects the draft per surface exactly as the guest slice', () => {
    const d = draft((x) => {
      x.customAccent = true;
      x.accent = '#c2410c';
      x.font = 'serif';
      x.coverUrl = 'https://res.cloudinary.com/demo/image/upload/v1/storefront-covers/b1/c.webp';
      x.announcement.text = 'Live music Friday';
      x.announcement.startsAt = '2099-01-01';
      x.announcement.surfaces = ['online'];
      x.social.instagram = '@rasoi';
      x.social.x = 'not a handle!!';
      x.contact.phone = true;
      x.contact.map = false;
      x.featuredIds = ['i1', 'i2'];
    });
    const online = previewStorefront(d, 'online', sources, 'luna');
    expect(online.configured).toBe(true);
    expect(online.theme.font).toBe('serif');
    expect(online.theme.accent?.light.primary).toBeDefined();
    expect(online.cover?.url).toContain('storefront-covers');
    // The day window isn't applied in the preview: a scheduled one shows.
    expect(online.announcement?.text).toBe('Live music Friday');
    expect(online.social).toEqual([{ platform: 'instagram', url: 'https://www.instagram.com/rasoi/' }]);
    expect(online.contact).toMatchObject({ phone: '+91 98765 43210', address: '14 MG Road, Pune' });
    expect(online.contact.map).toBeUndefined();
    expect(online.contact.email).toBeUndefined();
    expect(online.about).toBe('A family kitchen.');
    expect(online.featured?.itemIds).toEqual(['i1', 'i2']);

    const table = previewStorefront(d, 'table', sources, 'luna');
    expect(table.cover).toBeNull();
    expect(table.announcement).toBeNull();
  });

  it('shows the map pin only when the owner keeps it on and a pin exists', () => {
    expect(previewStorefront(draft(), 'online', sources, 'luna').contact.map).toBeDefined();
    expect(
      previewStorefront(draft(), 'online', { ...sources, hasMapPin: false }, 'luna').contact.map,
    ).toBeUndefined();
  });
});
