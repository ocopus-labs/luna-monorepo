import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
import { NotFoundException } from '@nestjs/common';
import { GUEST_NOTICE_VERSION } from '@ocopus/domain';
import { BusinessPrivacyService } from './business-privacy.service';

// Pricing v3 P4: the guest plan gates read the cached access state; these
// fixtures have no subscription tables, so every feature is granted here.
jest.mock('src/lib/billing/guest-feature', () => {
  const testing = jest.requireActual<typeof GuestFeatureTesting>(
    'src/lib/billing/guest-feature.testing',
  );
  return {
    ...jest.requireActual<object>('src/lib/billing/guest-feature'),
    loadGuestFeatureState: jest.fn(() =>
      Promise.resolve(testing.grantedGuestAccess()),
    ),
  };
});

/**
 * The per-restaurant guest notice (compliance PR-5): only what the restaurant
 * publishes, nothing for a deleted business, and a notice URL only over https.
 */
const make = (row: unknown) => {
  const prisma = {
    restaurant: { findUnique: jest.fn().mockResolvedValue(row) },
  };
  return { service: new BusinessPrivacyService(prisma as any), prisma };
};

const row = (over: Record<string, unknown> = {}) => ({
  name: 'Spice Route',
  slug: 'spice-route',
  status: 'active',
  address: { street: '12 MG Road', city: 'Pune', state: 'Maharashtra' },
  settings: {
    privacy: {
      contactEmail: 'privacy@spiceroute.test',
      contactPhone: '+91 98200 00000',
      noticeUrl: 'https://spiceroute.test/privacy',
    },
    ordering: { onlineOrdering: { enabled: true } },
  },
  enabledFeatures: ['qr-ordering', 'tables', 'loyalty'],
  ...over,
});

describe('BusinessPrivacyService.guestNotice', () => {
  it('notice 1.2 (CX8): delivery is listed only with delivery on and online delivery accepted', async () => {
    const on = make(
      row({
        settings: {
          ordering: {
            onlineOrdering: { enabled: true, acceptsDelivery: true },
          },
        },
        enabledFeatures: ['delivery'],
      }),
    );
    expect((await on.service.guestNotice('spice-route')).uses).toEqual([
      'online',
      'reviews',
      'notifications',
      'delivery',
    ]);
    const off = make(row({ enabledFeatures: [] }));
    expect((await off.service.guestNotice('spice-route')).uses).toEqual([
      'online',
      'reviews',
      'notifications',
    ]);
    expect(GUEST_NOTICE_VERSION).toBe('1.3');
  });

  it('returns the published contact, notice link and where details are collected', async () => {
    const { service, prisma } = make(row());
    await expect(service.guestNotice('spice-route')).resolves.toEqual({
      business: {
        name: 'Spice Route',
        slug: 'spice-route',
        locality: 'Pune, Maharashtra',
      },
      contact: { email: 'privacy@spiceroute.test', phone: '+91 98200 00000' },
      noticeUrl: 'https://spiceroute.test/privacy',
      uses: ['qr', 'online', 'waitlist', 'loyalty', 'reviews', 'notifications'],
      noticeVersion: GUEST_NOTICE_VERSION,
      // No Guest pages settings: the business palette, device theme, Inter.
      storefront: {
        theme: {
          mode: 'auto',
          font: 'default',
          basePalette: 'luna',
          accent: null,
        },
        // i18n PR 4: English only until the owner offers more.
        languages: { offered: ['en'], default: 'en' },
      },
    });
    // Never the street address, staff or guest rows: a narrow select.
    const select = prisma.restaurant.findUnique.mock.calls[0][0].select;
    expect(Object.keys(select).sort()).toEqual(
      [
        'address',
        'enabledFeatures',
        // Pricing v3: the id keys the plan read (theme gate).
        'id',
        'name',
        'settings',
        'slug',
        'status',
      ].sort(),
    );
  });

  it('drops a non-https notice URL and blank contacts', async () => {
    const { service } = make(
      row({
        settings: {
          privacy: { contactEmail: '  ', noticeUrl: 'http://x.test' },
        },
        enabledFeatures: [],
      }),
    );
    const res = await service.guestNotice('spice-route');
    expect(res.contact).toEqual({ email: null, phone: null });
    expect(res.noticeUrl).toBeNull();
    expect(res.uses).toEqual([]);
  });

  it('carries the guest page theme (GC1) from the same row, and nothing else of it', async () => {
    const { service, prisma } = make(
      row({
        settings: {
          palette: 'graphite',
          storefront: {
            theme: { accent: '#ffd400', mode: 'dark', font: 'serif' },
            announcement: { text: 'Live music', surfaces: ['online'] },
            social: { instagram: '@spiceroute' },
          },
        },
      }),
    );
    const res = await service.guestNotice('spice-route');
    expect(Object.keys(res.storefront)).toEqual(['theme', 'languages']);
    expect(res.storefront.theme).toMatchObject({
      mode: 'dark',
      font: 'serif',
      basePalette: 'graphite',
    });
    expect(res.storefront.theme.accent?.light.primary).toBeDefined();
    expect(prisma.restaurant.findUnique).toHaveBeenCalledTimes(1);
  });

  it('404s a deleted or unknown business', async () => {
    await expect(make(null).service.guestNotice('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      make(row({ status: 'deleted' })).service.guestNotice('spice-route'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
